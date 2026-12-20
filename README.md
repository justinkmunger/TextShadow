# Text Shadow for FM-DX Webserver

Text Shadow provides a read-only WebSocket stream of the FM-DX Webserver receiver state without opening a normal `/text` connection. Its subscribers do not contribute to the webserver's user count or trigger tuner controls, allowing Scanner to operate when the receiver has no interactive viewers.

## Installation

1. Copy `TextShadow.js` and the entire `TextShadow` folder into your FM-DX Webserver `plugins` directory.
2. Restart the webserver so Text Shadow appears in the administration plugin list.
3. Enable **Text Shadow** and restart the webserver again.

The plugin uses the `ws` library already included in FM-DX Webserver. It was tested against the customized 1.4.2 HF2 server and uses the existing plugin loader and server modules.

## Configuration

The plugin creates `plugins_configs/TextShadow.json` on its first startup with these defaults.

```json
{
    "port": 8081,
    "host": "0.0.0.0"
}
```

- `port` selects the independent WebSocket listener port. Set it to an unused port on each receiver.
- `host` selects the listening address. `0.0.0.0` listens on all IPv4 network interfaces, and `127.0.0.1` restricts it to applications on the receiver itself.

Restart FM-DX Webserver after editing the configuration. If the chosen port is unavailable or the configuration is invalid, the plugin logs an error and the main webserver remains running.

When using the default port, connect to `ws://RECEIVER_HOST:8081/text-shadow`. The port must be reachable by the client. The plugin accepts direct WebSocket connections and uses the main webserver's IP and autonomous-system ban checks for the connecting TCP peer.

## Test the endpoint

Run this from the FM-DX Webserver installation directory, replacing the port if necessary.

```bash
node -e '
const WebSocket = require("ws");
const ws = new WebSocket("ws://127.0.0.1:8081/text-shadow");
ws.on("message", message => {
    const { freq, sig, users } = JSON.parse(message.toString());
    console.log(`Frequency: ${freq} MHz | Signal: ${sig} | Users: ${users}`);
});
ws.on("error", console.error);
'
```

Each message contains a current receiver snapshot with the same JSON fields as the original `/text` endpoint. The plugin sends an initial snapshot immediately, followed by a snapshot every 75 ms while clients are connected. Snapshots may repeat while the tuner is idle. The `users` field represents the actual webserver user count, excluding Text Shadow connections.

Press `Ctrl+C` to disconnect the test client. The endpoint closes connections that send application messages because it is intended for receiving data only.
