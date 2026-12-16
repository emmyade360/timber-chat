// One SQLite connection for the whole JS runtime: the app's screens and the
// background tasks (notification replies) read and write the same chats.
import { createSqliteRepo } from "./sqliteRepo.js";

let shared = null;
export const sharedRepo = () => (shared ||= createSqliteRepo());
