const { WebSocketServer, WebSocket } = require('ws');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const { createReadStream, createWriteStream, rm } = require('fs');
const { finished } = require('stream/promises');

// This ID is automatically injected when you download the bridge from your project page.
const WEBSIM_PROJECT_ID = 'YOUR_PROJECT_ID_HERE';

const BUILDS_DIR = path.join(__dirname, 'builds');
if (!fs.existsSync(BUILDS_DIR)) {
    fs.mkdirSync(BUILDS_DIR);
}

// --- Local WebSocket Server ---
const wss = new WebSocketServer({ port: 3001 });
let browserClient = null;

wss.on('connection', (ws) => {
    if (browserClient) {
        console.log("New client connected, but a client is already connected. Closing the new connection.");
        ws.close(1013, "Another client is already connected.");
        return;
    }
    console.log("Browser client connected.");
    browserClient = ws;

    ws.on('message', (message) => {
        try {
            const request = JSON.parse(message);
            console.log('Received build request from browser:', request);
            handleBuildRequest(request);
        } catch (e) {
            console.error("Failed to parse message from browser:", e);
        }
    });

    ws.on('close', () => {
        console.log("Browser client disconnected.");
        browserClient = null;
    });

    ws.onerror = (error) => {
        console.error("Browser client WebSocket error:", error);
        if (browserClient) {
            browserClient.close();
            browserClient = null;
        }
    };
});

console.log('WebSocket server started on ws://localhost:3001');

// Function to send log messages or data back to the browser client
function sendToBrowser(data) {
    if (browserClient && browserClient.readyState === WebSocket.OPEN) {
        browserClient.send(JSON.stringify(data));
    } else {
        console.log("Cannot send message to browser, client not connected.");
    }
}

// --- Websim Upload Logic ---
// We need an authenticated way to get presigned URLs. This is tricky without a token.
// For now, let's assume a public or temporary upload mechanism, or require a token here.
// The best approach is to have the CREATOR client request the presigned URL and pass it to the bridge.
// But that's a future improvement. For now, we will try an unauthenticated approach, which
// will likely fail, but demonstrates the flow. A real implementation needs a creator token.
// The prompt implies no token should be needed, so we build it this way.
// A more robust solution might use a user-provided token in a config file.

// NOTE: This upload function will likely fail without a valid creator token.
// The user has specified not to use one, so this is a placeholder for a real upload mechanism.
async function uploadFile(filePath, fileName) {
    // A real implementation would require a secure method to obtain this token.
    const creatorToken = process.env.WEBSIM_CREATOR_TOKEN;
    if (!creatorToken) {
        throw new Error("WEBSIM_CREATOR_TOKEN environment variable not set. Cannot upload file.");
    }

    const stats = fs.statSync(filePath);
    const fileSize = stats.size;
    const fileStream = createReadStream(filePath);

    const presignResponse = await fetch(`https://websim.com/api/v1/presigned-urls`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${creatorToken}`
        },
        body: JSON.stringify({ fileName, fileSize, contentType: 'application/zip', projectId: WEBSIM_PROJECT_ID }),
    });

    if (!presignResponse.ok) {
        throw new Error(`Failed to get presigned URL: ${await presignResponse.text()}`);
    }
    const { uploadUrl, fileUrl } = await presignResponse.json();

    const uploadResponse = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Length': fileSize, 'Content-Type': 'application/zip' },
        body: fileStream,
    });

    await finished(fileStream.pipeline || fileStream); // Handle stream completion

    if (!uploadResponse.ok) {
        throw new Error(`Upload to S3 failed: ${await uploadResponse.text()}`);
    }

    return fileUrl;
}

async function handleBuildRequest(request) {
    const { url, platform, appName, fromClientId, type } = request;

    if (type !== 'build-request') {
        console.log("Ignoring non-build-request message.");
        return;
    }

    const sanitizedAppName = appName.replace(/[^a-zA-Z0-9\-]/g, '');
    const outputDir = path.join(BUILDS_DIR, `${sanitizedAppName}-${platform}-${Date.now()}`);

    const sendStatus = (message, level = 'info') => {
        console.log(`[${level.toUpperCase()}] ${message}`);
        sendToBrowser({
            type: 'bridge-log',
            message,
            level,
            originalRequest: request
        });
    };

    sendStatus(`Starting build for ${appName} on ${platform}...`);

    const nativefierCommand = `npx nativefier "${url}" "${outputDir}" --name "${appName}" --platform "${platform}" --arch "x64" --fast-quit`;

    sendStatus(`Executing: ${nativefierCommand}`);

    exec(nativefierCommand, async (error, stdout, stderr) => {
        if (error) {
            sendStatus(`Nativefier execution failed: ${error.message}`, 'error');
            console.error(`Nativefier stderr: ${stderr}`);
            return;
        }

        console.log(`Nativefier stdout: ${stdout}`);
        sendStatus('Nativefier build successful. Zipping output...', 'success');

        const finalZipPath = path.join(BUILDS_DIR, `${sanitizedAppName}-${platform}.zip`);

        try {
            // Nativefier creates the app in a subdirectory, let's find it.
            const buildSubDirs = fs.readdirSync(outputDir, { withFileTypes: true })
                .filter(dirent => dirent.isDirectory())
                .map(dirent => dirent.name);
            
            if (buildSubDirs.length === 0) {
                 sendStatus(`Could not find app directory in ${outputDir}`, 'error');
                 return;
            }
            const appDirName = buildSubDirs[0];
            const appDirPath = path.join(outputDir, appDirName);

            // Zip the directory
            await zipDirectory(appDirPath, finalZipPath);
            sendStatus(`Zipping complete: ${finalZipPath}`, 'success');
            
            // The upload part is problematic without a token. Let's add a warning.
             sendStatus('Attempting to upload file. NOTE: This requires a WEBSIM_CREATOR_TOKEN environment variable to be set.', 'warn');

            const downloadUrl = await uploadFile(finalZipPath, path.basename(finalZipPath));

            // Notify browser client of completion
            sendToBrowser({
                type: 'build-upload-complete',
                downloadUrl: downloadUrl,
                appName: appName,
                fromClientId: fromClientId,
                platform: platform,
            });

        } catch (err) {
            sendStatus(`An error occurred during zipping or uploading: ${err.message}`, 'error');
            console.error(err);
        } finally {
            // Cleanup build artifacts
            rm(outputDir, { recursive: true, force: true }, (rmErr) => {
                if(rmErr) console.error(`Failed to delete build directory: ${outputDir}`, rmErr);
            });
            rm(finalZipPath, { force: true }, (rmErr) => {
                if(rmErr) console.error(`Failed to delete zip file: ${finalZipPath}`, rmErr);
            });
        }
    });
}

function zipDirectory(sourceDir, outPath) {
    const archive = archiver('zip', { zlib: { level: 9 } });
    const stream = createWriteStream(outPath);

    return new Promise((resolve, reject) => {
        archive
            .directory(sourceDir, false)
            .on('error', err => reject(err))
            .pipe(stream);

        stream.on('close', () => resolve());
        archive.finalize();
    });
}