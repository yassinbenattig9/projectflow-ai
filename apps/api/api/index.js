// Vercel entry: every path is rewritten here (vercel.json); the compiled Hono app answers it.
import app from "../dist/app.js";

const handler = (req) => app.fetch(req);
export const GET = handler, POST = handler, PATCH = handler, DELETE = handler, OPTIONS = handler;
