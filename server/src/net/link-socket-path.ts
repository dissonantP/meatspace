import { join } from "node:path";

/** `<config>/link.sock`: where this machine's Meatspace client passes on what the linked Meatspace asks (see Served). */
export const linkSocketPath = (configDir: string) => join(configDir, "link.sock");
