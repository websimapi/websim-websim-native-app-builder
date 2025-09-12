# Websim Nativefier Bridge

This Node.js application acts as a local bridge between your Websim page and the `nativefier` command-line tool. It listens for build requests from your browser client and executes them on your local machine.

## Prerequisites

- [Node.js](https://nodejs.org/) (LTS version recommended)
- `npm` (comes with Node.js)

## Setup and Running

1.  **Unzip this project folder** to a location of your choice on your computer.

2.  **Open a terminal or command prompt** and navigate into the unzipped `websim-nativefier-bridge` directory.

    ```sh
    cd path/to/websim-nativefier-bridge
    ```

3.  **Install the dependencies.** This will download `nativefier`, `ws`, and other required packages. This might take a few minutes.

    ```sh
    npm install
    ```

4.  **Run the server.**

    ```sh
    npm start
    ```

You should see a message saying `WebSocket server started on ws://localhost:3001`.

**That's it!** Keep this terminal window open. Your browser client on the Websim page will now be able to connect to this bridge and send build jobs. The status on the webpage should change to "Connected".

