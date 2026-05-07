import dotenv from "dotenv";
import { buildApp } from "./app.js";

dotenv.config();

const app = buildApp();
const port = Number(process.env.PORT || 3000);

app
  .listen({ port, host: "0.0.0.0" })
  .then(() => {
    app.log.info(`server started on ${port}`);
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
