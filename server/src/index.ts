import { app } from "./app.js";
import { isTestEnv } from "./env.js";
import { log } from "./log.js";

const port = Number(process.env.PORT ?? 3000);

app.listen(port, () => {
  log.info("server_start", { port, testMode: isTestEnv, url: `http://localhost:${port}` });
});
