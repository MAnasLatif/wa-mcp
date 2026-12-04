import process from "node:process";
import { connectAccount } from "./sign-in/connect-command.js";

process.exitCode = await connectAccount(process.argv.slice(2), {
  env: process.env,
  fetch,
  write: (text) => process.stdout.write(text),
});
