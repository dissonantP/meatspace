// The API contract shared by the server and the web UI.

// So the web can tell a reply that failed its schema from other errors.
export { ZodError } from "zod";
export * from "./activity";
export * from "./agents";
export * from "./auth";
export * from "./briefing";
export * from "./bytes";
export * from "./claude-accounts";
export * from "./conversation";
export * from "./daily";
export * from "./docs";
export * from "./environments";
export * from "./flows";
export * from "./health";
export * from "./heartbeat";
export * from "./inbox";
export * from "./instructions";
export * from "./machines";
export * from "./notifications";
export * from "./origin";
export * from "./quiet";
export * from "./reporting";
export * from "./requests";
export * from "./roles";
export * from "./schedule";
export * from "./sent";
export * from "./shared-instructions";
export * from "./space-state";
export * from "./spaces";
export * from "./styling";
export * from "./subscriptions";
export * from "./system";
export * from "./tasks";
export * from "./terminals";
export * from "./usage";
export * from "./wiki";
export * from "./workflows";
