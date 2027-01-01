import { randomBytes } from "node:crypto";
import { mkdirSync, watchFile } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { type AgentCliId, type AgentCliStatus, DEFAULT_HOST, HOME_SPACE_ID, isReady } from "@meatspace/shared";
import { ActivityLog } from "./activity/log";
import { AgentTokens } from "./agent-api/tokens";
import { endedAmong } from "./agents/async-tasks";
import { codexAdapterCommand, codexCli, codexSetup } from "./agents/cli/codex";
import { codexExec } from "./agents/cli/codex-exec";
import { thisMachine } from "./agents/cli/codex-machine";
import { backgroundCli, type DetectClis, detectClis, oneAtATime, readyClis } from "./agents/clis";
import { codexLogin } from "./agents/codex-login";
import { adapterCommand } from "./agents/holder/adapters";
import { RemoteHolder } from "./agents/holder/remote";
import { HolderUpdate, waitingHere } from "./agents/holder-update";
import { HostAdmin } from "./agents/host-admin";
import { HostError } from "./agents/host-exec";
import { remoteHost } from "./agents/hosts";
import { LimitResumer, ResumeAfterLimitSetting } from "./agents/limit";
import { AgentLogins } from "./agents/logins";
import { ConflictError } from "./agents/manager";
import { DEFAULT_MODE } from "./agents/modes";
import { hostOf, isMeatspaceHost, isRemote, meatspaceHost, setMeatspaceHost } from "./agents/off-machine";
import { Registry } from "./agents/registry";
import { type LostWork, RESUME_GAP_MS, resumeAfterTurn, resumePrompt } from "./agents/resume";
import { ResumeCutOff, wasAtWork } from "./agents/resume-cut-off";
import { readNotices } from "./agents/transcripts";
import { CLIENT_INSTALLER, createApp, endTerminals } from "./app";
import { MayEmbed } from "./auth/embedding";
import { OwnAddress } from "./auth/own-address";
import { ScriptToken } from "./auth/script-token";
import { hasSessionCookie } from "./auth/session";
import { Auth } from "./auth/store";
import { BackgroundWork } from "./background/machine";
import { forJudging } from "./background/run";
import { agentsWithChain } from "./chain";
import { InboxStore } from "./chain/inbox";
import { ReportingPrompts } from "./chain/prompts";
import { SummaryRewrite } from "./chain/rewrite";
import { commandSummarizer, type Summarizer, SummarizerError, SummarizerSetting } from "./chain/summarizer";
import { instructions as toolInstructions } from "./chain/tools";
import { claudeAccounts } from "./claude-accounts/here";
import { claudePaths, useClaudeDir } from "./claude-accounts/paths";
import { AccountWatch } from "./claude-accounts/watch";
import { clientDir } from "./client/config";
import { dropOwnSettings, loadConfig } from "./config";
import { DayEndSetting } from "./daily/day-end";
import { Environments } from "./environments/admin";
import { pastUses } from "./flows/past-uses";
import { runnableWorkflow, spaceSession } from "./flows/run";
import { spaceReader } from "./flows/session";
import { FlowStore } from "./flows/store";
import { Giving } from "./handover/giving";
import { Library, usedIn } from "./handover/library";
import type { Stores } from "./handover/stores";
import { HandoverTaker } from "./handover/taking";
import { lifecycle } from "./health/lifecycle";
import { released, startHold } from "./health/on-hold";
import { type Keeps, RestartWait, type Work } from "./health/restart-wait";
import { MachineInstructions } from "./instructions/machine-instructions";
import { SkillOverridesSetting } from "./instructions/overrides";
import { Sharing } from "./instructions/sharing";
import { InstructionsStore } from "./instructions/store";
import { LinkAdmin, linkFolder } from "./linked/admin";
import { clientHere } from "./linked/client-here";
import { Linking } from "./linked/linking";
import { Links } from "./linked/links";
import { handlerMayWrite, linkMayFor } from "./linked/not-written";
import { Offering } from "./linked/offering";
import { LinkTerminals } from "./linked/operated-terminals";
import { Others } from "./linked/others";
import { Peers, peerSocketPath } from "./linked/peers";
import { LinkRequests } from "./linked/requests";
import { refusedRun, refusedStart } from "./linked/scheduled";
import { Served } from "./linked/served";
import { LinkSites } from "./linked/sites";
import { linkCommand } from "./linked/ssh";
import { Taking } from "./linked/taking";
import { linkedTerminals } from "./linked/terminal-attach";
import { LinkedWorkers } from "./linked/workers";
import { AccountShare } from "./machines/account-share";
import { useHosts } from "./machines/hosts";
import { levelsIn, MachineLevels } from "./machines/levels";
import { DisconnectedError } from "./machines/link";
import { Machines } from "./machines/machines";
import { SharedSync } from "./machines/shared-sync";
import { MachineSites } from "./machines/sites";
import { spaceLevelsOf } from "./machines/space-levels";
import { systemReading } from "./machines/system";
import { TerminalsEverywhere } from "./machines/terminals";
import { linkRoutes, listenLinkSocket } from "./net/link-socket";
import { listenScriptSocket } from "./net/script-socket";
import { guardSource } from "./net/source-guard";
import { notificationsFor } from "./notify";
import { behindAlerts, linkedAlerts, sendAlerts } from "./notify/alerts";
import { RepliesSetting } from "./replies";
import { statusesOf } from "./requests/board";
import { importOldTracker, stoppedAt } from "./requests/import";
import type { StandingOptions } from "./requests/standing";
import { TaskStarter } from "./requests/starter";
import { migrateRoles } from "./roles/migrate";
import { RoleStore } from "./roles/store";
import { Scheduler } from "./schedule/scheduler";
import { loadSettings } from "./settings";
import { ShortcutsSetting } from "./shortcuts";
import { Sites } from "./site/sites";
import { AgentsAcrossSetting } from "./spaces/across-machines";
import { AllowedFolders } from "./spaces/allowed-folders";
import { newSpaceSettings, putHomeOnReadyCli, SpaceDefaultsSetting } from "./spaces/defaults";
import { attachmentsRoot, SpaceFolders } from "./spaces/folders";
import { MachineMoves } from "./spaces/machine-move";
import { PinsSetting } from "./spaces/pins";
import { SpacesRoot } from "./spaces/root";
import { deleteSpace } from "./spaces/routes";
import { SpaceStore } from "./spaces/store";
import { TimingLog } from "./speech/timings";
import { Transcriber } from "./speech/transcriber";
import { LoadMonitor } from "./system/load";
import { loadReader } from "./system/read";
import { Tasks } from "./tasks/tasks";
import { HerdrCoreBackend } from "./terminals/herdr-core/backend";
import { hcStarter } from "./terminals/herdr-core/start";
import { attachTerminalSockets } from "./terminals/socket";
import { isService, Updates } from "./updates/updates";
import { readClaudeUsage } from "./usage/claude-usage";
import { readCodexUsage } from "./usage/codex-usage";
import { cachedUsage } from "./usage/routes";
import { codexSessionDirs, SpaceUsage, TokenUsage, UsageElsewhere } from "./usage/space-usage";

// A file watcher out of system watches (ENOSPC) must never take the server down: whatever made it falls back by itself.
process.on("uncaughtException", (e: NodeJS.ErrnoException, origin) => {
  if (e.code === "ENOSPC" && /watch/i.test(`${e.syscall ?? ""} ${e.message}`)) {
    console.error("a file watcher failed, carried on:", e);
    return;
  }
  console.error(origin, e);
  process.exit(1);
});

// Started with node's --title (deploy/run.sh), the process goes by that name, but node then calls its main thread
// "node-MainThread", which is the name ps, top and earlyoom see. Setting the title again names the thread too.
const { title } = process;
if (process.execArgv.some((arg) => arg.startsWith("--title="))) process.title = title;

// The folder of the program that runs this machine's agents (agents/holder/main.ts), where it's a process of its own; else
// they run in this one, and end with it. Not an environment variable: a server an agent starts to try something would have it.
const { agents: agentsFolder } = parseArgs({ options: { agents: { type: "string" } } }).values;
const config = loadConfig();
dropOwnSettings();
useClaudeDir(config.claudeDir);
const auth = new Auth(config.configDir);
// Until first run sets the password, only someone with this link (printed in the server's log) can.
const setupToken = auth.hasPassword() ? undefined : randomBytes(24).toString("base64url");
const settings = loadSettings(config.configDir);
setMeatspaceHost(settings.runsOn);
const roles = new RoleStore(join(config.claudeDir, "agents"), config.configDir);
// Roles used to live in Meatspace's config folder; they move to the Claude agents folder once.
const oldRolesDir = join(config.configDir, "agents");
const migrated = migrateRoles(oldRolesDir, roles.dir);
if (migrated.moved.length) console.log(`roles moved to ${roles.dir}: ${migrated.moved.join(", ")}`);
for (const name of migrated.clashes)
  console.error(`role ${name} not moved: ${roles.dir} already has an agent with that name; it stays in ${oldRolesDir}`);
const spaceDefaults = new SpaceDefaultsSetting(config.configDir);
const { dataDir } = config;
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const { onHold, heldSince, releasing } = startHold(config.configDir, dataDir);
lifecycle.onHold = onHold;
if (onHold) console.log("on hold: nothing starts by itself");
const codexHomeDir = join(config.configDir, "codex-home");
const codexLogins = codexLogin(codexHomeDir, () => readCodexUsage(codexHomeDir));
/** The agent CLIs on this machine; Codex's login is asked about too. */
let seenClis: AgentCliStatus[] | undefined;
const detectHere = oneAtATime(async () => {
  const seen = await codexLogins.checked(await detectClis());
  seenClis = seen;
  return seen;
});
const detect: DetectClis = (work, host) => (isMeatspaceHost(host) ? detectHere() : work.clis());
const ready = readyClis(detectHere);
const lookForClis = () => void ready.refresh().catch((e) => console.error("agent CLIs:", e));
lookForClis();
setInterval(lookForClis, 60_000).unref();
// What's ready is this machine's: a space on another host takes the defaults as they are.
const spaces = new SpaceStore(dataDir, (host = DEFAULT_HOST) =>
  newSpaceSettings(spaceDefaults, roles, isMeatspaceHost(host) ? ready.get() : []),
);
// Agents on this machine work in the projects folder and the spaces roots (see SpacesRoot.all).
// and the allowed folders the user lists in Admin.
const localRoots = () => [config.projectsDir, ...spacesRoot.all(), ...allowedFolders.get()];
const spacesRoot = new SpacesRoot(config.configDir, spaces, {
  resolveFolder: (path) => agents.resolveFolder(path),
  onChange: () => agents.setLocalRoots(localRoots()),
});
const allowedFolders = new AllowedFolders(
  config.configDir,
  () => agents.setLocalRoots(localRoots()),
  (roots, path) => agents.listLocalFoldersUnder(roots, path),
);
const activity = new ActivityLog(dataDir);
const instructions = new InstructionsStore(config.claudeDir);
const skillOverrides = new SkillOverridesSetting(config.configDir);
importOldTracker(dataDir, spaces);
const inbox = new InboxStore(dataDir);
const flows = new FlowStore(dataDir);
const resumeAfterLimit = new ResumeAfterLimitSetting(config.configDir);
const agentsAcross = new AgentsAcrossSetting(config.configDir);
const levels = new MachineLevels(() => levelsIn(config.configDir), spaceLevelsOf(dataDir, spaces));
const pins = new PinsSetting(config.configDir);
// The summarizer's own empty folder, owner-only, so nothing in it can be planted.
const summarizerDir = join(config.configDir, "summarizer");
mkdirSync(summarizerDir, { recursive: true, mode: 0o700 });
// Runs whatever is set to run every so often (subscriptions' scheduled briefings, scheduled tasks).
const scheduler = new Scheduler(join(dataDir, "schedule.json"));
const spaceFolders = new SpaceFolders(spaces, {
  attachments: attachmentsRoot(dataDir),
  root: () => spacesRoot.get(),
  resolveFolder: (path, host) => agents.resolveFolder(path, host),
  checkHost: (host) => agents.checkHost(host),
  remote: (host) => agents.remoteFolders(host),
  wake: (host) => agents.wakeHost(host),
  asleep: (host) => agents.asleep(host),
});
const summarizer = new SummarizerSetting(config.configDir, (chosen) => backgroundWork.cli(chosen));
const replies = new RepliesSetting(config.configDir);
const shortcuts = new ShortcutsSetting(config.configDir);
const codexInstructions = () => toolInstructions(settings.supportSpaceId, undefined, false, replies.settings());
const prompts = new ReportingPrompts(config.configDir);
// Agents use the app's API as themselves, each session with its own token.
// Host scripts post messages with the token in the config folder.
const scriptToken = new ScriptToken(config.configDir);
const agentTokens = new AgentTokens((id) => agents.get(id) !== undefined);
/** Writes the background work's texts, on the machine that does it; `limits` over what Admin sets. Not on hold. */
const writer = (limits: Partial<ReturnType<typeof summarizer.all>> = {}, judging = false): Summarizer => {
  if (onHold) return () => Promise.reject(new SummarizerError("Meatspace is on hold"));
  return commandSummarizer(
    () => ({ ...summarizer.all(), ...limits }),
    summarizerDir,
    async (s) => {
      const { cli, model } = await summarizer.current(s);
      if (!isMeatspaceHost(backgroundWork.host()))
        return (prompt, timeoutSeconds) => backgroundWork.write({ cli, model, prompt, timeoutSeconds, judging });
      if (cli === "codex") return { ...(await codexExec(codexHomeDir)), model };
      return { command: judging ? forJudging(s.command) : s.command, model };
    },
  );
};
const summarize = writer();
// Short, and with a queue of its own so it doesn't wait behind briefings.
const judge = writer({ timeoutSeconds: 30, concurrency: 1 }, true);
const noticingLogin =
  (run: Summarizer): Summarizer =>
  (prompt) =>
    run(prompt).catch((e) => {
      codexLogins.failed(e);
      throw e;
    });
const codexFolders = {
  dir: codexHomeDir,
  claudeDir: config.claudeDir,
  attachments: join(config.dataDir, "attachments"),
};
const registry = new Registry(dataDir);
const {
  agents,
  briefings,
  chain,
  summaries,
  subscriptions,
  spaceAgents,
  spaceSummaries,
  descriptions,
  updates,
  tracker,
  daily,
  needsYou,
  calls,
  workers,
  across,
} = agentsWithChain({
  dayEnd: new DayEndSetting(config.configDir),
  holding: { claudeDir: config.claudeDir, codexHome: codexHomeDir },
  registry,
  projectsDir: join(config.claudeDir, "projects"),
  notices: (id) => readNotices(join(config.claudeDir, "projects"), id),
  roles,
  flows,
  inbox,
  skillOverrides: () => skillOverrides.get(),
  resumeAfterLimit: () => resumeAfterLimit.get(),
  agentsAcross: () => agentsAcross.get(),
  levels,
  roots: localRoots(),
  command: adapterCommand("claude"),
  defaultCli: (host) =>
    (newSpaceSettings(spaceDefaults, roles, isMeatspaceHost(host) ? ready.get() : []).agentCli ??
      "claude") as AgentCliId,
  codex: {
    cli: codexCli(
      thisMachine({ claudeDir: config.claudeDir, home: codexHomeDir, dir: join(config.configDir, "codex") }),
      codexInstructions,
    ),
    command: codexAdapterCommand(codexFolders),
  },
  ...(agentsFolder && {
    holder: Object.assign(new RemoteHolder(agentsFolder), {
      env: (cli: AgentCliId, packages: string) => (cli === "codex" ? codexSetup(codexFolders, packages) : undefined),
      update: waitingHere(agentsFolder),
    }),
  }),
  hosts: Object.fromEntries(
    // Those with a client come below (useHosts).
    Object.entries(settings.hosts).flatMap(([name, host]) => (host.client ? [] : [[name, remoteHost(host)]])),
  ),
  activity,
  judge: noticingLogin(judge),
  summarize: noticingLogin(summarize),
  prompts,
  inputChars: settings.summaries.contextTokens,
  scheduler,
  dataDir,
  onHold,
  ...(heldSince && { heldSince }),
  supportSpaceId: settings.supportSpaceId,
  replies,
  linking: () => linking,
  linkRefuses: (task) => refusedStart(links, levels, task),
  spaces: { store: spaces, folders: spaceFolders },
  api: { fetch: (req) => app.fetch(req), tokenOf: (id) => agentTokens.of(id) },
});
const usageElsewhere = new UsageElsewhere(
  () => agents.list(),
  async (host, ids) => agents.recordsOn(host).tokensUsed(ids),
);
// Other machines' clients, which this connects to (see machines/machines.ts).
const machines = new Machines(config.configDir);
const backgroundWork: BackgroundWork = new BackgroundWork({
  chosen: () => summarizer.all().host,
  machines,
  levels,
  detectHere,
});
const sharing = new Sharing(config.claudeDir, config.configDir);
const shared = new SharedSync(machines, sharing, new MachineInstructions(config.claudeDir, config.configDir));
const sites = new Sites(spaces, spaceFolders);
const machineSites = new MachineSites({
  machines,
  on: (machine) => sites.on(machine),
  secret: () => auth.secret,
  addressOf: (machine) => agents.hostInfo().find(({ name }) => name === machine)?.sitesAddress,
  deliver: (machine, message) => spaceAgents.messageFromSite(machine, message),
});
// A machine may connect, or fail to, while startup still waits below: the hosts aren't checked for that, as their first
// check there covers it.
let hostsChanged = () => {};
const applyHost = useHosts(machines, agents, {
  settings: () => loadSettings(config.configDir).hosts,
  codexInstructions,
  onChange: () => hostsChanged(),
  // Both are made further down, long before a machine is first let go.
  inUse: async (name) => moves.isMoving || terminals.anyOn(name),
});
// The links between Meatspaces (see linked/): what each may have, what the other ends are given, what's asked of
// them, and the connections of those this side dials or is dialled for.
const links = new Links(dataDir);
levels.links = links;
links.on("change", (id) => levels.tell(links.originOf(id)));
// Spaces handed over between two of them (see handover/).
const handoverStores: Stores = {
  library: new Library({
    flows,
    roles,
    usedBy: usedIn({ flows, spaces, sessions: registry, inbox, tasks: () => tasks.list() }),
    reader: (space) => spaceReader(levels, spaces, agents, space),
  }),
  spaces,
  sessions: registry,
  activity,
  requests: tracker,
  closures: { handover: () => briefings.closedState() },
  // Made further down: nothing is handed over before then.
  get tasks() {
    return tasks;
  },
  subscriptions,
  updates,
  uses: flows.uses,
  follows: flows.follows,
  descriptions,
  summaries: spaceSummaries,
  // Made further down too.
  get senders() {
    return notifications.store;
  },
  chats: { handover: () => notifications.store.chatsHandover() },
  needsYou,
  pins,
  inbox,
};
const giving = new Giving({
  dataDir,
  links,
  stores: handoverStores,
  agents,
  // With no terminal server there are none open.
  terminals: () => terminals.list().catch(() => []),
  closeTerminal: (id) => terminals.kill(id),
  // Only a machine with a client can be seen to be off.
  connected: (host) => !machines.has(host) || machines.connected(host),
  levelOf: (host) => levels.ofMachine(host),
  moving: (space) => moves.isMovingSpace(space),
});
// What this one gives of its own, and takes of the others' (linked/offering.ts, linked/taking.ts).
const offering = new Offering(config.claudeDir, () => taking.followed());
// The terminals are made further down: nothing asks about them before that.
const linkTerminals = new LinkTerminals({
  file: join(dataDir, "link-terminals.json"),
  get: async (id) => terminals.get(id),
  kill: async (id) => terminals.kill(id),
  onHold,
});
// Workers across links, both ways (linked/workers.ts).
// As the board's; the schedules and limits are filled in once there are those.
const standingOptions: StandingOptions = {
  tracker,
  spaces,
  spaceAgents,
  agents,
  inbox,
  linkName: (id) => links.get(id)?.name,
};
const linkedWorkers = new LinkedWorkers({
  links,
  spaces,
  folders: spaceFolders,
  resolveFolder: (path) => agents.resolveFolder(path, meatspaceHost()),
  spaceAgents,
  inbox,
  roles,
  tracker,
  levels,
  setting: () => agentsAcross.get(),
  notRemove: async (id) => {
    const under = spaces.subtree(id);
    const open = await terminals.list().catch(() => []);
    return open.some((t) => under.has(t.spaceId)) ? "a terminal is open in that space or below it" : undefined;
  },
  remove: (id) =>
    deleteSpace(
      {
        spaces,
        folders: spaceFolders,
        onDeleted: async (ids) => {
          await Promise.all([spaceAgents.end(ids), endTerminals(terminals, ids)]);
        },
      },
      id,
    ),
  standings: () => statusesOf(standingOptions),
});
const ownAddress = new OwnAddress(dataDir);
const served = new Served({
  address: () => ownAddress.get(),
  workers: linkedWorkers,
  links,
  spaces,
  spaceAgents,
  agents,
  inbox,
  activity,
  descriptions,
  levels,
  offering,
  api: (request, link) => app.fetch(request, { linkUser: link }),
  tracker,
  terminals: linkTerminals,
  around: (id) => sites.around(id),
  handover: (link, ask) => giving.answer(link, ask),
  lend: async () => {
    const lent = await claudeAccounts().lend();
    if (!("not" in lent) || lent.not !== "ran-out") return lent;
    await detectHere().catch(() => undefined);
    return claudeAccounts().lend();
  },
});
const linkFiles = linkFolder(dataDir);
const peers: Peers = new Peers({
  links,
  folder: linkFiles,
  serve: (link) => linkRoutes(served, () => link).fetch,
  request: (asked) => linkRequests.take(asked),
  up: (link) => {
    others.now(link);
    void others.sync(link);
    void taking.refresh().catch(() => undefined);
    void handoverTaker.resume();
  },
  onHold,
});
const notifications = notificationsFor(config.configDir);
links.on("behind", behindAlerts(notifications.notifier));
const others = new Others({
  workers: linkedWorkers,
  news: linkedAlerts(notifications),
  links,
  machines,
  peers: (link) => peers.channel(link),
  peerFetch: (link) => peers.fetcher(link),
  spaces,
  spaceAgents,
  inbox,
  descriptions,
  onHold,
  tracker,
});
const linking: Linking = new Linking({
  links,
  others,
  served,
  inbox,
  levels,
  workers: { linked: linkedWorkers, tracker, spaces, setting: () => agentsAcross.get() },
  answered: (id) => chain.answeredOverLink(id),
});
const taking: Taking = new Taking({
  claudeDir: config.claudeDir,
  configDir: config.configDir,
  links,
  channel: (link) => others.channel(link),
  sharing,
  offering: () => offering,
  accounts: claudeAccounts,
  onAccount: (switched) => {
    if (switched) accountWatch.isAnother(meatspaceHost());
    agents.loginRestored(meatspaceHost());
  },
  client: clientHere,
  onHold,
});
const serveCommand = (link: string) =>
  linkCommand(homedir(), resolve(import.meta.dirname, "../../deploy/run.sh"), peerSocketPath(config.configDir), link);
const linkRequests = new LinkRequests({ links, folder: linkFiles, serveCommand, home: homedir(), onHold });
const linkSites = new LinkSites({
  links,
  // One that comes with a machine only asks, every few seconds: silent this long, it's off, gone or cut off.
  connected: ({ id, way }) => (way.kind === "asked" ? served.collecting(id, 15_000) : peers.connected(id)),
  full: (link) => levels.ofOrigin(links.originOf(link)) === "full",
  sites,
  handlerMayWrite: (space, path) => handlerMayWrite(sites.around(space), space, path),
  secret: () => auth.secret,
  send: (link, space, text) => spaceAgents.promptFromLinkedSite(space, text, links.originOf(link, "user")),
  dataDir,
});
levels.onChange(() => linkSites.end());
const linkAdmin = new LinkAdmin({
  spaceName: (id) => (spaces.has(id) ? spaces.get(id).name : undefined),
  requests: linkRequests,
  home: homedir(),
  links,
  others,
  served,
  peers,
  folder: linkFiles,
  serveCommand,
});
const handoverTaker = new HandoverTaker({
  dataDir,
  links,
  stores: handoverStores,
  fetch: (link) => peers.fetcher(link),
  resolveFolder: (path) => agents.resolveFolder(path, meatspaceHost()),
  projectsDir: join(config.claudeDir, "projects"),
  loosestMode: () => spaceDefaults.get().permissionMode ?? DEFAULT_MODE,
  hasRole: (id) => roles.get(id) !== undefined,
  sendMode: () => notifications.store.sendMode,
  client: { attachments: join(homedir(), ".meatspace", "attachments"), siteStorage: join(clientDir(), "site-storage") },
  arrived: () => void chain.retry(),
  onHold,
});
others.start();
taking.start();
peers.start(peerSocketPath(config.configDir));
linkRequests.start();
sendAlerts({
  agents,
  spaces,
  updates,
  ...notifications,
  happened: (space, ...events) => links.happened(space, ...events),
});
const moves = new MachineMoves({
  spaces,
  folders: spaceFolders,
  spaceAgents,
  agents,
  machines,
  levels,
  prefixOf: (host) => loadSettings(config.configDir).hosts[host]?.prefix,
  schedules: () => tasks.list(),
  terminals: (spaceId) => terminals.list(spaceId),
  notNow: () => {
    if (onHold) return "Meatspace is on hold";
    return stopping || restartWait.holding || isResuming()
      ? "Meatspace is restarting: try again in a minute"
      : undefined;
  },
  dataDir,
  claudeDir: config.claudeDir,
  ownFolders: [config.configDir, dataDir, config.claudeDir, codexHomeDir],
});
// Before anything goes to the agents: a move that was cut off left some pointed at the other machine.
await moves.recover();
// Those that may have gone on without a server, on any machine: taken over or cut off once everything listens (goOn, below).
const left = new Set(agents.left());
// Another host's transcripts are there: a file here by a session id its agent chose would be someone else's.
const localNotices = (id: string) => readNotices(join(config.claudeDir, "projects"), id);
/** What the session is told of what it lost with its agent, once (the log gets a mark): undefined if that's nothing. */
function lostBy(id: string, cutOffTurn: boolean, { lost: tasks, ended, wakeup }: LostWork) {
  for (const { taskId } of ended) activity.record(id, { type: "background_task", taskId, state: "completed" });
  // One the limit cut off waits for the reset (see LimitResumer), unless it has lost work to hear of.
  const cutOff = cutOffTurn && !agents.isCutOffByLimit(id);
  if (!cutOff && !tasks.length && !wakeup) return undefined;
  for (const { taskId } of tasks) activity.record(id, { type: "background_task", taskId, state: "lost" });
  if (wakeup) activity.record(id, { type: "wakeup_set", at: wakeup, lost: true });
  return resumePrompt(cutOff, tasks, wakeup);
}
// The other sessions, whose agent ended with the server before this one at the latest. On hold, all of it stays as it is in the logs, for the
// start after it.
const gone = agents.list().filter(({ id }) => !left.has(id));
const atWork = onHold ? [] : gone.filter(({ id }) => wasAtWork(activity.events(id)));
// What's handed over, or was, gets nothing delivered.
giving.holdAll();
// Delivers what was waiting in inboxes before a restart, and everything from now on. Those going on, with something to
// be resumed with or a turn that waits for a login, still owe what they owed.
chain.start(new Set([...left, ...atWork.map(({ id }) => id), ...agents.turnsWaitingForLogin()]));
if (!onHold) {
  spaceAgents.sendCutOff(heldSince);
  workers.tellCutOff(heldSince);
}
// The sessions whose cut-off turn is from before this start.
const fromLastRun = new Set(gone.map(({ id }) => id));
const sendResume = (id: string, text: string) =>
  agents.prompt(id, text, { continues: true, fromLastRun: fromLastRun.has(id) });
const resumeFailed = (id: string, e: unknown) => console.error(`resume ${id}:`, e);
// A turn Claude Code started on load makes the prompt a conflict: it goes at that turn's end instead of being lost.
const { defer: deferResume, waiting: deferred } = resumeAfterTurn(agents, sendResume, resumeFailed);
let resumesLeft = 0;
let resuming = Promise.resolve();
/** Resumes one more session, after the others: each wakes an agent process, and memory is tight. */
function resumeLater(id: string, text: string) {
  resumesLeft++;
  resuming = resuming.then(async () => {
    await sendResume(id, text).catch((e) => deferResume(id, text, e));
    await new Promise((r) => setTimeout(r, RESUME_GAP_MS));
    resumesLeft--;
  });
}
/** Whether turns a restart cut off are still to be resumed, or run. */
const isResuming = () => resumesLeft > 0 || [...deferred.keys()].some((id) => agents.get(id)?.state === "running");
// Whatever ran an agent ended without its session being ended: this server's last run, or what runs a machine's agents.
const resumer = new ResumeCutOff({
  log: (id) => activity.events(id),
  ended: async (id, host, taskIds) =>
    isRemote({ host }) ? agents.recordsOn(host).endedTasks(id, taskIds) : endedAmong(taskIds, await localNotices(id)),
  isAway: (e) => e instanceof DisconnectedError,
  resume: (id, cutOffTurn, work) => {
    const text = agents.get(id) && lostBy(id, cutOffTurn, work);
    if (text) resumeLater(id, text);
    else if (!cutOffTurn && agents.get(id)?.state === "idle") chain.notResumed(id);
  },
});
machines.on("change", (host) => resumer.again(host));
for (const { id, host } of atWork) resumer.cutOff(id, hostOf({ host }));
agents.on((e) => {
  if (e.type !== "cut_off" || onHold) return;
  if (e.fromLastRun) fromLastRun.add(e.id);
  else fromLastRun.delete(e.id);
  const session = agents.get(e.id);
  if (session) resumer.cutOff(e.id, hostOf(session));
});
// Both have things written on what they hear.
if (!onHold) {
  subscriptions.start();
  descriptions.start();
}
const tasks = new Tasks({
  agents,
  chain,
  inbox,
  spaces,
  folders: spaceFolders,
  spaceAgents,
  scheduler,
  activity,
  dataDir,
  onHold,
  linkRefuses: (task) => refusedRun(links, levels, task),
  moving: (space) => moves.isMovingSpace(space) || !!spaces.held(space),
  workflow: runnableWorkflow(flows, roles, (id) => spaceReader(levels, spaces, agents, id), spaceSession(spaces)),
  usedWorkflow: (space, flow) => flows.uses.add(space, flow),
});
tasks.start();
giving.start();
handoverTaker.start();
if (releasing) tasks.skipMissed();
spaceAgents.goOn(left);
await agents.goOn();
await moves.goOn();
// Once, as the record of which spaces use which workflows starts: what was used before it.
if (flows.uses.isNew)
  flows.uses.fill(
    pastUses({ flows: flows.list(), spaces: spaces.list(), sessions: agents.list(), tasks: tasks.list(), activity }),
  );
/** On hold, its clocks stay as they are. */
const startSchedule = () => (onHold ? () => {} : scheduler.start());
let stopSchedule = startSchedule();
if (releasing && heldSince) released(dataDir, heldSince);
const spaceName = (id?: string) => (id && spaces.has(id) ? spaces.get(id).name : undefined);
/** By host: a new version of what runs its agents. */
const holderUpdates = new Map<string, HolderUpdate>();
// A deploy waits here until no agent is working. What it holds back meanwhile is on disk: the inboxes, the schedule's
// clocks (what came due runs at the next start) and the marks of turns the limit cut off.
const restartWorking = (keeps: Keeps): Work[] => [
  ...agents
    .atWork((host) => (isMeatspaceHost(host) ? keeps.here : keeps.elsewhere))
    .map(({ id, doing }) => {
      const session = agents.get(id);
      return { spaceId: session?.spaceId, name: spaceName(session?.spaceId) ?? session?.title ?? id, doing };
    }),
  ...tasks.commandsRunning().map((spaceId) => ({
    spaceId,
    name: spaceName(spaceId) ?? spaceId,
    doing: "a scheduled command",
  })),
  // The turns a restart cut off start one at a time, and only this process knows what each was to be told.
  ...(isResuming() ? [{ name: "turns the last restart cut off", doing: "resuming" }] : []),
  ...(moves.isMoving ? [{ name: "a space", doing: "moving to another machine" }] : []),
  ...environments.atWork().map((name) => ({ name, doing: "being made or deleted" })),
  ...([...holderUpdates.values()].some((update) => update.isSwitching)
    ? [{ name: "the agents", doing: "moving to a new version of what runs them" }]
    : []),
];
const restartWait = new RestartWait({
  working: restartWorking,
  hold: (waitsFor) => {
    stopSchedule();
    const { changed, release } = chain.hold(waitsFor);
    return {
      changed,
      release: () => {
        if (!stopping) stopSchedule = startSchedule();
        release();
      },
    };
  },
});
// Right from both server/src and server/dist, like webDist.
const selfUpdates = new Updates({
  root: resolve(import.meta.dirname, "../.."),
  configDir: config.configDir,
  isService,
  working: (keeps) => restartWorking(keeps),
  agentsApart: !!agentsFolder,
});
// Not waited for: nothing may come between the agents going on and the app they call.
void selfUpdates.commit().then((commit) => {
  lifecycle.commit = commit;
});
if (!onHold) selfUpdates.startChecking();
const holderUpdateOn = (host: string) =>
  new HolderUpdate(() => agents.updateOf(host), {
    host,
    renew: (since, end) => agents.renewHolder(host, since, end),
    // The end of a deploy's wait is a restart of this server, which would come in the middle.
    busy: () => stopping || restartWait.holding || isResuming() || moves.isMoving,
    lost: ({ id, at }) => {
      // The agent can't be told any more, or not on hold: left in the log, the next server tells it.
      if (stopping || onHold) return;
      fromLastRun.delete(id);
      const text = agents.get(id) && lostBy(id, false, { lost: [], ended: [], wakeup: at });
      if (text) resumeLater(id, text);
    },
  });
setInterval(() => {
  const hosts = agents.hostNames();
  for (const host of holderUpdates.keys()) if (!hosts.includes(host)) holderUpdates.delete(host);
  for (const host of hosts) {
    const update = holderUpdates.get(host) ?? holderUpdateOn(host);
    holderUpdates.set(host, update);
    void update.look().catch((e) => console.error("agents: their update:", e));
  }
}, 10_000).unref();
// The hosts spaces are on are tried now and on every check, so one that's down shows as offline.
const checkHosts = () => {
  void agents.checkHosts(spaces.hosts());
  void usageElsewhere.look();
  // Turns that waited for the machine that judges them.
  needsYou.retry();
};
hostsChanged = checkHosts;
checkHosts();
// Shells live in herdr-core, or in another machine's client, so they outlive this server.
// A socket the user named is a core they run themselves.
const terminals = new TerminalsEverywhere(
  new HerdrCoreBackend(config.hcSocket, config.hcSocketNamed ? undefined : hcStarter()),
  machines,
  (spaceId) => (spaces.has(spaceId) ? hostOf(spaces.get(spaceId).settings) : undefined),
);
// Those whose link stopped letting them be while this server was down.
void linkTerminals.sweep();
// A machine that has just woken gets these before it gets work: its Claude login may have run out while it slept.
machines.prepare = (name) => Promise.all([accountShare.settled(name), shared.settled(name)]);
const logins = new AgentLogins({ terminals, agents, detect, borrows: (host) => accountShare.borrows(host) });
// A session here that Codex refused for its login says more than its login status does.
agents.on((e) => {
  if (e.type !== "login_required") return;
  const session = agents.get(e.id);
  if (session?.cli === "codex" && !isRemote(session)) codexLogins.refused();
  if (session && isRemote(session) && session.cli !== "codex") accountShare.loginFailed(hostOf(session));
});
// Sessions that were waiting for a login before a restart go on now if it's back meanwhile.
void logins.checkWaiting();
// The periodic check: idle agents are put to sleep to free memory, inbox deliveries that failed
// because their host was unreachable are tried again, and so are logins agents wait for.
setInterval(() => {
  void logins.checkWaiting();
  void agents.sleepIdle(settings.sleepAfterMinutes * 60_000).catch((e) => console.error("sleep check:", e));
  void chain.retry();
  // A machine that was too slow to say what had ended there.
  for (const host of spaces.hosts()) resumer.again(host);
  checkHosts();
}, settings.checkEveryMinutes * 60_000).unref();
// The agents this process runs itself don't outlive it, however it exits; messages they were streaming are kept.
process.on("exit", () => {
  tasks.stopAll();
  activity.flushAll((id) => agents.goesOn(id));
  void agents.close();
});
/** How long a stop waits for what the agents' tool calls are doing. */
const FINISH_CALLS_MS = 30_000;
/** And then for the agents' own process to say it has the answers. */
const ANSWERS_TAKEN_MS = 5_000;
let stopping = false;
async function stop() {
  // A second signal stops it at once.
  if (stopping) return;
  stopping = true;
  // What comes due, and what's between agents, waits for the next server.
  stopSchedule();
  chain.hold();
  agents.takeNoMore();
  await moves.stop();
  await environments.close();
  await calls.finished(FINISH_CALLS_MS);
  await agents.answersTaken(ANSWERS_TAKEN_MS);
  await agents.close();
  await machineSites.close();
  others.stop();
  taking.stop();
  giving.stop();
  handoverTaker.stop();
  peers.close();
  shared.close();
  accountShare.close();
  await machines.close();
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => void stop().finally(() => process.exit(0)));
/** The usage of the plan an agent CLI is logged in with on a host: this one's own for one on its Claude account. */
const usageOf = (cli: AgentCliId, host: string) => {
  const own = !isMeatspaceHost(host) && !(cli === "claude" && accountShare.borrows(host));
  if (own) return agents.recordsOn(host).planUsage(cli);
  return cli === "codex" ? readCodex() : readUsage();
};
const limitResumer = new LimitResumer({
  agents,
  enabled: () => resumeAfterLimit.get(),
  usage: usageOf,
  failed: (id, text, e) => {
    // Held for the turn's end, where resumeCutOff looks again at whether it's still wanted.
    if (e instanceof ConflictError) return deferLimitResume(id, text, e);
    agents.clearLimitCutOff(id);
    resumeFailed(id, e);
  },
  gapMs: RESUME_GAP_MS,
});
const { defer: deferLimitResume } = resumeAfterTurn(agents, (id, text) => agents.resumeCutOff(id, text), resumeFailed);
setInterval(() => {
  if (!onHold && !restartWait.holding && !stopping)
    void limitResumer.tick().catch((e) => console.error("resume after limit:", e));
}, 60_000).unref();
tracker.noteOldStops((id) => stoppedAt(activity.events(id)));
const taskStarter = new TaskStarter({
  tracker,
  levels,
  spaces,
  spaceAgents,
  agents,
  inbox,
  schedules: tasks,
  mayStart: () => !onHold && !restartWait.holding && !stopping && !isResuming(),
  usage: usageOf,
});
standingOptions.schedules = tasks;
standingOptions.limitedUntil = taskStarter.limitedUntil;
setInterval(() => void taskStarter.tick().catch((e) => console.error("starting tasks:", e)), 60_000).unref();
// Cookies are stateless, so a logout can't tell which sockets were its own: it closes all of them. So does
// a password set from the shell, once the server sees the file's new secret.
const endSockets = () => {
  terminalSockets.closeAll();
  notifications.watching.endAll();
};
auth.watch(endSockets);
// Run in the summarizer's empty folder, so no project's settings are picked up.
const readUsage = cachedUsage(() => readClaudeUsage(settings.usage.command, summarizerDir));
const readCodex = cachedUsage(() =>
  readCodexUsage(codexHomeDir).catch((e) => {
    codexLogins.failed(e);
    throw e;
  }),
);
// Another account on a host, however that came: what was read of the one before says nothing now.
const accountWatch = new AccountWatch(
  async (host) => (await agents.workOn(host)?.accounts.list()) ?? { accounts: [] },
  (host) => {
    if (isMeatspaceHost(host) || accountShare.borrows(host)) readUsage.clear();
    limitResumer.accountChanged();
    taskStarter.forgetUsedUp();
    agents.accountChanged(host);
  },
);
const accountShare = new AccountShare({
  machines,
  configDir: config.configDir,
  accounts: claudeAccounts,
  // Asking Claude how its login is has it renew one that runs out, as `ready` does every minute.
  renew: detectHere,
  onChange: (host) => accountWatch.isAnother(host),
  waits: (host) => agents.list().some((s) => hostOf(s) === host && s.cli !== "codex" && s.loginRequired),
  goOn: (host) => agents.loginRestored(host),
});
// A login made or renewed here goes to the others right away.
watchFile(claudePaths().credentials, { interval: 5000, persistent: false }, () => void accountShare.all());
// Also what keeps the saved login as new as the live one, whose tokens Claude renews.
const lookAtAccounts = () => {
  void accountShare.all();
  for (const host of new Set([meatspaceHost(), ...spaces.hosts()]))
    void accountWatch.look(host).catch((e) => {
      if (!(e instanceof HostError)) console.error(`looking at the Claude account on ${host}:`, e);
    });
};
lookAtAccounts();
setInterval(lookAtAccounts, 120_000).unref();
// The bar shows one plan: Claude's, or Codex's where only that one is ready.
const usageCli = backgroundCli(detectHere);
const readShownUsage = async () => {
  // The plan of the machine that does the background work.
  const host = backgroundWork.host();
  return usageOf(await (isMeatspaceHost(host) ? usageCli() : backgroundWork.cli(summarizer.all().cli)), host);
};
// This machine's own load, read as each client reads its.
const localLoad = loadReader(new LoadMonitor(), async () => ({
  pids: [process.pid, agents.holderPid],
  // Without herdr-core its terminals just aren't told apart.
  terminals: await terminals.list(undefined, { others: [] }).catch(() => []),
  sessionIds: agents.list().map((s) => s.id),
}));
const hostAdmin = new HostAdmin(
  config.configDir,
  agents,
  levels,
  (host) => spaces.hosts().has(host),
  detect,
  applyHost,
  (host) => machines.tryNow(host),
);
const environments = new Environments({
  configDir: config.configDir,
  dataDir,
  hosts: hostAdmin,
  machines,
  wake: (host) => agents.wakeHost(host),
  spaces,
  createSpace: (req) => spaceFolders.create(spaces.withDefaults(req)),
  installer: CLIENT_INSTALLER,
  onHold,
});
environments.resume();
agents.settingUp = (host) => environments.making(host);
const app = createApp({
  // With a queue of its own, so someone waiting for it doesn't wait behind briefings.
  asked: noticingLogin(writer({ concurrency: 1 })),
  ...config,
  environments,
  selfUpdates,
  prewarmDocs: true,
  clis: () => seenClis,
  auth,
  agentTokens,
  scriptToken,
  agents,
  inbox,
  chain,
  roles,
  flows,
  spaces: { store: spaces, folders: spaceFolders },
  spaceAgents,
  spaceDefaults,
  hosts: hostAdmin,
  spacesRoot,
  allowedFolders,
  mayEmbed: new MayEmbed(config.configDir),
  skillOverrides,
  resumeAfterLimit,
  agentsAcross,
  across,
  levels,
  pins,
  replies,
  shortcuts,
  activity,
  instructions,
  terminals,
  machines,
  shared,
  machineSites,
  linkSites,
  ownAddress,
  linkMay: linkMayFor(links, sites),
  moves,
  subscriptions,
  spaceSummaries,
  descriptions,
  reporting: { summarizer, prompts, rewrite: new SummaryRewrite(summaries, summarizer), background: backgroundWork },
  tasks,
  notifications,
  usage: readShownUsage,
  tracker,
  limitedUntil: taskStarter.limitedUntil,
  daily,
  spaceUsage: new SpaceUsage(
    (id) => {
      const ids = spaces.subtree(id);
      return agents.list().filter((s) => s.spaceId && ids.has(s.spaceId));
    },
    new TokenUsage(
      join(config.claudeDir, "projects"),
      readUsage,
      { dirs: codexSessionDirs(codexHomeDir), weekly: readCodex, shown: async () => (await usageCli()) === "codex" },
      () => accountWatch.changedAt(meatspaceHost()),
    ),
    usageElsewhere,
  ),
  system: systemReading({
    work: (host) => {
      if (isMeatspaceHost(host)) return { load: localLoad };
      return agents.hostNames().includes(host) ? agents.workOn(host) : undefined;
    },
    needsUpdate: (host) => machines.list().some((m) => m.name === host && m.needs === "update"),
    asleep: (host) => machines.asleep(host),
    sessions: () => agents.list(),
    space: (id) => (spaces.has(id) ? { name: spaces.get(id).name, host: spaces.get(id).settings.host } : undefined),
  }),
  // Right from both server/src and server/dist, like webDist.
  speech: new Transcriber(config.speechDir, resolve(import.meta.dirname, "../speech-worker.mjs")),
  speechTimings: new TimingLog(join(dataDir, "conversation-timings.jsonl")),
  linked: { admin: linkAdmin, others, taking, requests: linkRequests },
  handover: { giving, taker: handoverTaker },
  onLogout: endSockets,
  setupToken,
  cliReady: async () => {
    if (await logins.ready()) {
      await ready.refresh();
      putHomeOnReadyCli(spaces, ready.get());
      return true;
    }
    // None here: the machine the user picked for the background work has Home too.
    if (!(await backgroundWork.readyElsewhere())) return false;
    await putHomeOn(backgroundWork.host());
    return true;
  },
  logins,
  accountWatch,
  accountShare,
});
/** Sets Home to `host`, on an agent CLI that's ready there. */
async function putHomeOn(host: string) {
  spaces.change(HOME_SPACE_ID, spaceFolders.checked(HOME_SPACE_ID, { settings: { host } }));
  const clis = (await agents.workOn(host)?.clis()) ?? [];
  putHomeOnReadyCli(
    spaces,
    clis.filter(isReady).map((c) => c.id),
  );
}
const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
    // An idle connection stays open longer than the clients that reuse one keep it: a proxy in front
    // (tailscale serve, like any Go client, keeps them 90 seconds) or a test's API client. Closed
    // sooner, one sent on just as it closes is reset.
    serverOptions: { keepAliveTimeout: 95_000 },
  },
  () => {
    console.log(`meatspace on http://${config.host}:${config.port} (config: ${config.configDir})`);
    if (setupToken) console.log(`first run: open http://${config.host}:${config.port}/?setup=${setupToken}`);
  },
);
const terminalSockets = attachTerminalSockets(
  server,
  terminals,
  { loggedIn: (req) => hasSessionCookie(req.headers.cookie, auth.secret) },
  undefined,
  linkedTerminals(others, links),
);
if (config.allowedSource) guardSource(server, config.allowedSource);
listenScriptSocket(config.configDir, scriptToken, spaceAgents, restartWait);
listenLinkSocket(config.configDir, served, () => links.asked()?.id);
