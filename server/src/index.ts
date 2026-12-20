import { app } from "./app.js";
import { isTestEnv } from "./env.js";

const port = Number(process.env.PORT ?? 3000);

app.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}${isTestEnv ? " (TEST database)" : ""}`);
});
