import type { AccountsWork } from "../hosts/work";
import { loginProgram } from "../terminals/remote";
import { ClaudeAccounts } from "./accounts";
import { AccountError } from "./files";
import { claudePaths } from "./paths";

/** This machine's, as this process finds Claude's files. */
export const claudeAccounts = () => new ClaudeAccounts(claudePaths());

export function accountsHere(): AccountsWork {
  return {
    list: async () => claudeAccounts().list(),
    switch: async (id) => claudeAccounts().switch(id),
    remove: async (id) => claudeAccounts().remove(id),
    add: async () => loginProgram([], "claude", { CLAUDE_CONFIG_DIR: claudeAccounts().startAdd() }),
  };
}

/** A host where there's no switching, and why. */
export function noAccounts(why: string): AccountsWork {
  const refuse = async () => {
    throw new AccountError(why);
  };
  return { list: async () => ({ unsupported: why, accounts: [] }), switch: refuse, remove: refuse, add: refuse };
}
