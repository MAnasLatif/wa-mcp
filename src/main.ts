import process from "node:process";
import { start } from "./startup.js";

process.exitCode = start(process.env, process.stdout, process.stderr);
