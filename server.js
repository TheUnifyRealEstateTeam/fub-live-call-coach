import express from "express";
import { createApp } from "./apps/server/dist/index.js";

// Imported so the host detects this as an Express app.
void express;

const { server } = await createApp();

export default server;
