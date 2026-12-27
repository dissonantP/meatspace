import type { makeTestAgents } from "../agents/testing/fake";
import { Chain } from "../chain/chain";
import { chatOnly } from "../machines/levels";
import { SpaceAgents } from "./agent";
import type { SpaceFolders } from "./folders";
import type { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

/** Each space's agent, for tests of the spaces API, on the test agents `kit` (a chain that isn't started). */
export const makeTestSpaceAgents = (kit: ReturnType<typeof makeTestAgents>, store: SpaceStore, folders: SpaceFolders) =>
  new SpaceAgents({
    spaces: store,
    agents: kit.agents,
    chain: new Chain({ ...kit, spaces: store, record: kit.activity.record, levels: chatOnly() }),
    updates: new SpaceUpdates(kit.dir, store, kit.agents),
    folderOf: (id) => folders.agentFolder(id),
    attachmentsDir: (id) => folders.attachmentsDir(id),
  });
