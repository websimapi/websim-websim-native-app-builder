const WebSocket = require('ws');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');

const PORT = 3001;
const wss = new WebSocket.Server({ port: PORT });

const BUILDS_DIR = path.join(__dirname, 'builds');

if (!fs.existsSync(BUILDS_DIR)) {
    fs.mkdirSync(BUILDS_DIR);
}

console.log(`WebSocket server started on ws://localhost:${PORT}`);
console.log('Waiting for connection from the Websim client...');

wss.on('connection', ws => {
    console.log('Client connected.');

    ws.on('message', message => {
        try {
            const request = JSON.parse(message);
            console.log('Received build request:', request);
            handleBuildRequest(ws, request);
        } catch (error) {
            console.error('Failed to parse message:', error);
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid request format.' }));
        }
    });

    ws.on('close', () => {
        console.log('Client disconnected.');
    });
});

async function handleBuildRequest(ws, request) {
    const { url, platform, appName, fromClientId } = request;
    const sanitizedAppName = appName.replace(/[^a-zA-Z0-9\-]/g, '');
    const outputDir = path.join(BUILDS_DIR, `${sanitizedAppName}-${platform}-${Date.now()}`);

    const sendStatus = (message, level = 'info') => {
        console.log(`[${level.toUpperCase()}] ${message}`);
        ws.send(JSON.stringify({ type: 'status', message, level, originalRequest: request }));
    };
    
    sendStatus(`Starting build for ${appName} on ${platform}...`);

    // Let the frontend know we've received the command and are starting the process.
    // This helps the frontend pair the final binary blob with the original request.
    ws.send(JSON.stringify({ type: 'build-command-response', originalRequest: request }));

    const nativefierCommand = `npx nativefier "${url}" "${outputDir}" --name "${appName}" --platform "${platform}" --arch "x64" --fast-quit`;

    sendStatus(`Executing: ${nativefierCommand}`);

    exec(nativefierCommand, (error, stdout, stderr) => {
        if (error) {
            sendStatus(`Nativefier execution failed: ${error.message}`, 'error');
            console.error(`stderr: ${stderr}`);
            return;
        }

        console.log(`stdout: ${stdout}`);
        sendStatus('Nativefier build successful. Zipping output...', 'success');

        const finalZipPath = path.join(BUILDS_DIR, `${sanitizedAppName}-${platform}.zip`);
        const output = fs.createWriteStream(finalZipPath);
        const archive = archiver('zip', {
            zlib: { level: 9 }
        });

        output.on('close', () => {
            sendStatus(`Zipping complete. Sending ${archive.pointer()} total bytes.`, 'success');
            
            fs.readFile(finalZipPath, (err, data) => {
                if (err) {
                    sendStatus(`Failed to read zip file: ${err.message}`, 'error');
                    return;
                }

                // Create a JSON payload with metadata
                const metadata = JSON.stringify({
                    fromClientId: request.fromClientId,
                    appName: request.appName,
                    platform: request.platform
                });
                
                // Create a separator
                const separator = Buffer.from('\n---\n');

                // Combine metadata, separator, and zip data into a single buffer
                const combinedBuffer = Buffer.concat([Buffer.from(metadata), separator, data]);

                // Send the combined buffer
                ws.send(combinedBuffer, { binary: true });
                
                // Cleanup
                fs.rm(outputDir, { recursive: true, force: true }, () => {});
                fs.rm(finalZipPath, { force: true }, () => {});
            });
        });

        archive.on('warning', (err) => {
            if (err.code === 'ENOENT') {
                console.warn(err);
            } else {
                throw err;
            }
        });

        archive.on('error', (err) => {
            sendStatus(`Archiving failed: ${err.message}`, 'error');
            throw err;
        });

        archive.pipe(output);
        // The output of nativefier is a directory. Find the app directory inside it.
        const appDirName = fs.readdirSync(outputDir)[0];
        if(!appDirName) {
             sendStatus(`Could not find app directory in ${outputDir}`, 'error');
             return;
        }
        archive.directory(path.join(outputDir, appDirName), appName);
        archive.finalize();
    });
}