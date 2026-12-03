// scripts/demo-start.js
// Local demo (docs/LOCAL-DEMO.md): the app on http://localhost:3002, pointed at the Firebase
// emulators, signed in automatically as a made-up team member. Run: npm run demo
const { spawn } = require("child_process");

const env = { ...process.env, REACT_APP_LOCAL_DEMO: "1", PORT: process.env.PORT || "3002", BROWSER: "none" };
const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["react-scripts", "start"], { env, stdio: "inherit", shell: process.platform === "win32" });
child.on("exit", (code) => process.exit(code || 0));
