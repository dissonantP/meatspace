import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import type { ActivityLog } from "./activity/log";
import { activityRoutes } from "./activity/routes";
import { askOnPermissionCard } from "./agent-api/approval";
import { ownMachineOnly } from "./agent-api/own-machine";
import { isOwnRoute } from "./agent-api/own-space";
import { routeList } from "./agent-api/routes";
import type { AgentTokens } from "./agent-api/tokens";
import type { HostAdmin } from "./agents/host-admin";
import { agentCliRoutes, hostRoutes } from "./agents/host-routes";
import { type ResumeAfterLimitSetting, resumeAfterLimitRoutes } from "./agents/limit";
import { AgentLogins } from "./agents/logins";
import type { AgentManager } from "./agents/manager";
import { originOf } from "./agents/off-machine";
import { agentRoutes } from "./agents/routes";
import { schemeRoutes } from "./appearance/scheme";
import { framedOnlyBy, type MayEmbed, mayEmbedRoutes } from "./auth/embedding";
import { requireSession, usersOnly } from "./auth/middleware";
import type { OwnAddress } from "./auth/own-address";
import { type AuthRouteOptions, authRoutes } from "./auth/routes";
import type { ScriptToken } from "./auth/script-token";
import type { Auth } from "./auth/store";
import type { Chain } from "./chain/chain";
import type { InboxStore } from "./chain/inbox";
import { type Reporting, reportingRoutes } from "./chain/reporting-routes";
import type { SpaceDescriptions } from "./chain/space-descriptions";
import type { SpaceSummaries } from "./chain/space-summaries";
import { spaceSummaryRoutes } from "./chain/space-summary-routes";
import { subscriptionRoutes } from "./chain/subscription-routes";
import type { Subscriptions } from "./chain/subscriptions";
import type { Summarizer } from "./chain/summarizer";
import { claudeAccountRoutes } from "./claude-accounts/routes";
import type { AccountWatch } from "./claude-accounts/watch";
import type { DailyGoals } from "./daily/daily";
import { dailyRoutes } from "./daily/routes";
import type { Environments } from "./environments/admin";
import { environmentRoutes } from "./environments/routes";
import { flowEditorRoutes } from "./flows/editor";
import { flowBodyLimit, flowRoutes } from "./flows/routes";
import { runnableWorkflow, spaceSession, spaceWorkflowRoutes } from "./flows/run";
import { sessionReader, spaceReader } from "./flows/session";
import type { FlowStore } from "./flows/store";
import type { Giving } from "./handover/giving";
import { heldWrites } from "./handover/held-writes";
import { handoverRoutes } from "./handover/routes";
import type { HandoverTaker } from "./handover/taking";
import { healthRoutes } from "./health/routes";
import type { SkillOverridesSetting } from "./instructions/overrides";
import { instructionRoutes, skillOverrideRoutes } from "./instructions/routes";
import type { InstructionsStore } from "./instructions/store";
import type { LinkAdmin } from "./linked/admin";
import type { Others } from "./linked/others";
import type { LinkRequests } from "./linked/requests";
import { linkedRoutes } from "./linked/routes";
import { LINK_SITE_PATH, type LinkSites } from "./linked/sites";
import type { Taking } from "./linked/taking";
import { takingRoutes } from "./linked/taking-routes";
import type { AccountShare } from "./machines/account-share";
import { chatOnly, type MachineLevels } from "./machines/levels";
import type { Machines } from "./machines/machines";
import { OwnerCommands } from "./machines/owner-commands";
import { machineInfos, machineRoutes } from "./machines/routes";
import type { SharedSync } from "./machines/shared-sync";
import { sharingRoutes } from "./machines/sharing-routes";
import type { MachineSites } from "./machines/sites";
import { spaceLevelRoutes } from "./machines/space-level-routes";
import { ClientUpdates, isUpdating } from "./machines/update";
import type { Notifications } from "./notify";
import { notificationRoutes } from "./notify/routes";
import { gather } from "./overview/gather";
import { Overview } from "./overview/overview";
import { overviewRoutes } from "./overview/routes";
import { type RepliesSetting, repliesRoutes } from "./replies";
import { requestRoutes } from "./requests/routes";
import type { Tracker } from "./requests/tracker";
import { roleRoutes } from "./roles/routes";
import type { RoleStore } from "./roles/store";
import { loadSettings } from "./settings";
import { type ShortcutsSetting, shortcutsRoutes } from "./shortcuts";
import { siteApiRoutes, siteRoutes } from "./site/routes";
import { Sites } from "./site/sites";
import { AcrossMachines, type AgentsAcrossSetting, agentsAcrossRoutes } from "./spaces/across-machines";
import type { SpaceAgents } from "./spaces/agent";
import { spaceAgentRoutes } from "./spaces/agent-routes";
import type { AllowedFolders } from "./spaces/allowed-folders";
import type { SpaceDefaultsSetting } from "./spaces/defaults";
import type { LinkMay } from "./spaces/doc-routes";
import type { SpaceFolders } from "./spaces/folders";
import type { MachineMoves } from "./spaces/machine-move";
import { machineMoveRoutes } from "./spaces/machine-move-routes";
import { type PinsSetting, pinRoutes } from "./spaces/pins";
import type { SpacesRoot } from "./spaces/root";
import { allowedFoldersRoutes, spaceDefaultsRoutes, spaceRoutes, spacesRootRoutes } from "./spaces/routes";
import { scriptRoutes } from "./spaces/script-routes";
import type { SpaceStore } from "./spaces/store";
import { speechRoutes } from "./speech/routes";
import type { TimingLog } from "./speech/timings";
import type { Transcriber } from "./speech/transcriber";
import { type System, systemRoutes } from "./system/routes";
import { spaceMovesApproved, taskRoutes } from "./tasks/routes";
import type { Tasks } from "./tasks/tasks";
import type { TerminalBackend } from "./terminals/backend";
import { linkTerminalRoutes } from "./terminals/link-routes";
import { terminalRoutes } from "./terminals/routes";
import { updateRoutes } from "./updates/routes";
import type { Updates } from "./updates/updates";
import { usageRoutes } from "./usage/routes";
import { type SpaceUsage, spaceUsageRoutes } from "./usage/space-usage";

/**
 * Runs `check` only on requests from a browser, which (every one since about 2019) sends Origin or
 * Sec-Fetch-Site with a POST. Others (curl, scripts) can't be forged by a page, so a body-less POST
 * from them isn't refused.
 */
const fromBrowser =
  (check: MiddlewareHandler): MiddlewareHandler =>
  (c, next) =>
    c.req.header("origin") || c.req.header("sec-fetch-site") ? check(c, next) : next();

/** Beside the built server: scripts/pack-client.ts makes it. */
export const CLIENT_INSTALLER = join(import.meta.dirname, "meatspace-client.sh");

/** Builds the HTTP app. Each feature module mounts its routes under /api. */
export function createApp({
  auth,
  agentTokens,
  scriptToken,
  agents,
  inbox,
  chain,
  roles,
  flows,
  spaces,
  spaceAgents,
  spaceDefaults,
  hosts,
  environments,
  spacesRoot,
  allowedFolders,
  mayEmbed,
  skillOverrides,
  resumeAfterLimit,
  agentsAcross,
  levels = chatOnly(),
  across,
  pins,
  replies,
  shortcuts,
  machines,
  shared,
  machineSites,
  moves,
  linkSites,
  ownAddress,
  linkMay,
  activity,
  instructions,
  terminals,
  subscriptions,
  spaceSummaries,
  descriptions,
  reporting,
  onLogout,
  setupToken,
  cliReady,
  logins,
  accountWatch,
  accountShare,
  tasks,
  notifications,
  usage,
  spaceUsage,
  tracker,
  limitedUntil,
  daily,
  system,
  speech,
  speechTimings,
  linked,
  handover,
  webDist,
  prewarmDocs,
  configDir,
  clis,
  selfUpdates,
  asked,
}: {
  /** Writes what the user asks an agent for in Admin (a review of differences, a color scheme); left out by tests that don't use it. */
  asked?: Summarizer;
  auth: Auth;
  /** Agent sessions' tokens, which the API takes as well as the user's cookie; left out by tests that don't use them. */
  agentTokens?: AgentTokens;
  /** What host scripts post messages with (see scriptRoutes); left out by tests that don't use it. */
  scriptToken?: ScriptToken;
  agents: AgentManager;
  inbox: InboxStore;
  /** Left out by tests that don't use the chain of command. */
  chain?: Chain;
  roles: RoleStore;
  /** Left out by tests that don't use it. */
  flows?: FlowStore;
  /** Left out by tests that don't use it. */
  spaces?: { store: SpaceStore; folders: SpaceFolders };
  /** Each space's agent, which its state comes from; the spaces API needs it. Left out by tests that don't use it. */
  spaceAgents?: SpaceAgents;
  spaceDefaults?: SpaceDefaultsSetting;
  /** Left out by tests that don't use them. */
  hosts?: HostAdmin;
  /** Left out by tests that don't use them. */
  environments?: Environments;
  spacesRoot?: SpacesRoot;
  allowedFolders?: AllowedFolders;
  /** Left out by tests that don't use it: then nothing else may embed Meatspace. */
  mayEmbed?: MayEmbed;
  /** Left out by tests that don't use it. */
  skillOverrides?: SkillOverridesSetting;
  /** Left out by tests that don't use it. */
  resumeAfterLimit?: ResumeAfterLimitSetting;
  /** Left out by tests that don't use it. */
  agentsAcross?: AgentsAcrossSetting;
  /** What agents may do across machines, from agentsWithChain; without it, only send messages. */
  across?: AcrossMachines;
  /** What each other machine's agents may do, from agentsWithChain; without it, they can only send messages. */
  levels?: MachineLevels;
  /** Left out by tests that don't use it. */
  pins?: PinsSetting;
  replies?: RepliesSetting;
  shortcuts?: ShortcutsSetting;
  /** Left out by tests that don't use them. */
  machines?: Machines;
  /** Keeps their instructions in step; without it, there are none of their own to edit. */
  shared?: SharedSync;
  machineSites?: Pick<MachineSites, "address">;
  /** Left out by tests that don't use it. */
  moves?: MachineMoves;
  /** This one's Sites as linked Meatspaces open them; left out by tests that don't use them. */
  linkSites?: LinkSites;
  ownAddress?: OwnAddress;
  /** Which docs a linked one's move may rewrite wiki links in; without it, none. */
  linkMay?: LinkMay;
  activity: ActivityLog;
  /** Left out by tests that don't use it. */
  instructions?: InstructionsStore;
  terminals: TerminalBackend;
  /** Left out by tests that don't use the chain of command. */
  subscriptions?: Subscriptions;
  /** Left out by tests that don't use the chain of command. */
  spaceSummaries?: SpaceSummaries;
  /** Left out by tests that don't use the chain of command. */
  descriptions?: SpaceDescriptions;
  reporting?: Reporting;
  /** Runs on every logout and password change (main closes the terminal sockets). */
  onLogout?: AuthRouteOptions["onLogout"];
  setupToken?: string;
  cliReady?: AuthRouteOptions["cliReady"];
  /** Agent CLI logins; one on `terminals` and `agents` if left out. */
  logins?: AgentLogins;
  /** Claude's saved accounts are offered only with one. */
  accountWatch?: AccountWatch;
  /** Puts the other machines on this one's Claude account. */
  accountShare?: AccountShare;
  tasks?: Tasks;
  /** Left out by tests that don't use them. */
  notifications?: Notifications;
  /** Reads the plan's usage limits; left out by tests that don't use them. */
  usage?: () => Promise<import("@meatspace/shared").Usage>;
  /** Each space's share of the weekly usage; left out by tests that don't use it. */
  spaceUsage?: SpaceUsage;
  /** Left out by tests that don't use it. */
  tracker?: Tracker;
  /** Until when a space's agent isn't started on what it left (see TaskStarter). */
  limitedUntil?: (spaceId: string) => string | undefined;
  /** Left out by tests that don't use it. */
  daily?: DailyGoals;
  /** The task manager's readings; left out by tests that don't use them. */
  system?: System;
  /** Speech to text for conversation mode; left out by tests that don't use it. */
  speech?: Transcriber;
  /** Where conversation mode's timings go; left out by tests that don't use it. */
  speechTimings?: TimingLog;
  /** The Meatspaces this one is linked to; left out by tests that don't use them. */
  linked?: { admin: LinkAdmin; others: Others; taking?: Taking; requests?: LinkRequests };
  /** Handing spaces between linked Meatspaces; left out by tests that don't use it. */
  handover?: { giving: Giving; taker: HandoverTaker };
  webDist?: string;
  /** Reads every space's docs in the background once started, so the first doc opened needn't wait on it. */
  prewarmDocs?: boolean;
  /** Meatspace updating itself; left out by tests that don't use it. */
  selfUpdates?: Updates;
  /** Where the list of what needs the user keeps what they left as it is; without it there's no list. */
  configDir?: string;
  /** The agent CLIs on this machine, as last looked at. */
  clis?: () => import("@meatspace/shared").AgentCliStatus[] | undefined;
}) {
  // Without the user's setting it's closed.
  const decides =
    across ?? (spaces && new AcrossMachines({ spaces: spaces.store, agents, setting: () => "off", levels }));
  const onSignIn = (c: Context) => ownAddress?.seen(c, { signIn: true });
  const authApi = authRoutes(auth, { onLogout, setupToken, cliReady, onSignIn });
  const sites = spaces && new Sites(spaces.store, spaces.folders);
  const approve = askOnPermissionCard(agents, spaces?.store);
  const open = new Set(authApi.open.routes.map((r) => `${r.method} /api${r.path}`));
  const atWork = (name: string) => agents.workingOn(name);
  const updates: ClientUpdates | undefined =
    machines &&
    new ClientUpdates(machines, CLIENT_INSTALLER, undefined, undefined, (name) => !!commands?.isRunning(name));
  const commands: OwnerCommands | undefined =
    machines && shared && new OwnerCommands(machines, shared, (name) => isUpdating(updates, machines, name));
  const overview =
    configDir === undefined
      ? undefined
      : new Overview(
          configDir,
          () =>
            gather({
              agents,
              roles,
              spaceDefaults,
              machines,
              infos: () => (machines && updates ? machineInfos(machines, updates, shared, atWork) : []),
              shared,
              taking: linked?.taking,
              linkRequests: linked?.requests,
              ownAccount: (name) => {
                const host = loadSettings(configDir).hosts[name];
                return !!host?.client && host.ownClaudeAccount === true;
              },
              clis,
              accountWatch,
              notifications: notifications?.store,
              background: reporting?.background,
              environments,
              updates: selfUpdates,
            }),
          (id, machine, keep) => {
            shared?.sharing.keepOwn(id, machine, keep);
            void shared?.send(machine);
          },
        );
  const app = new Hono();
  // Before all else: no login, as its key is what lets (see linked/sites.ts), and framed by the other Meatspace's App,
  // so without the policy on who may frame this one. Every answer there is sandboxed instead.
  if (linkSites) app.route(LINK_SITE_PATH, linkSites.app());
  app
    .use(framedOnlyBy(() => mayEmbed?.now() ?? { origins: [], anyone: false }))
    // SameSite=Strict still lets same-site pages (other ports on this host) post forms; check their origin.
    .use("/api/*", fromBrowser(csrf()))
    .route("/api", authApi.open)
    // Host scripts, with their own token and nothing else.
    .route("/api", scriptToken && spaceAgents ? scriptRoutes(scriptToken, spaceAgents) : new Hono())
    // Everything under /api after this needs a session: the user's, or an agent's.
    .use("/api/*", requireSession(auth, { agents: agentTokens }))
    // Only the user's own browser says where they reach this Meatspace: not an agent, nor a link's user.
    .use("/api/*", async (c, next) => {
      if (!c.get("agentSession") && c.get("linkUser") === undefined) ownAddress?.seen(c);
      await next();
    })
    .use("/api/flows/*", flowBodyLimit)
    // An agent's calls act only on its own machine, but for what `across` allows.
    .use(
      "/api/*",
      ownMachineOnly({
        agents,
        spaces: spaces?.store,
        terminals,
        tasks,
        subscriptions,
        across: decides,
        levels,
        flows,
        roles,
      }),
    )
    .route("/api", authApi.session)
    // A space that's being or was handed over stays as it is: its chat, settings and docs can be read, no more.
    .use("/api/spaces/:id/*", held(spaces?.store))
    .use("/api/spaces/:id", held(spaces?.store))
    .use(
      "/api/*",
      heldWrites(spaces?.store, (name) => {
        const task = tasks?.list().find((t) => t.id === name);
        const subscription = subscriptions?.list().find((s) => s.id === name);
        return [
          agents.get(name)?.spaceId,
          task?.spaceId,
          task?.output?.spaceId,
          tracker?.requests.find((r) => r.id === name)?.home,
          subscription && agents.get(subscription.watcher)?.spaceId,
        ];
      }),
    )
    // What agents can use: every route behind a session, but the user's own.
    .get("/api/routes", (c): Response => {
      const own = !!c.get("ownOnly");
      const routes = routeList(
        app,
        (r) => open.has(`${r.method} ${r.path}`) || r.handlers.includes(usersOnly) || (own && !isOwnRoute(r)),
      );
      // `?path=` keeps the routes whose path contains it; `?compact=true` lists just "METHOD /path" lines.
      const { path, compact } = c.req.query();
      const found = path ? routes.filter((r) => r.path.includes(path)) : routes;
      return c.json(compact === "true" ? found.map((r) => `${r.method} ${r.path}`) : found);
    })
    .route("/api/health", healthRoutes)
    .route("/api/agents", agentRoutes(agents, inbox, levels, chain, spaces?.store))
    .route("/api/roles", roleRoutes(roles))
    .route(
      "/api/flows",
      flows
        ? flowRoutes(flows, roles, {
            of: (id) => agents.get(id)?.spaceId,
            has: (id) => spaces?.store.has(id) ?? false,
            reader: (id) => sessionReader(levels, agents.get(id)),
            scheduled: () =>
              tasks?.list().flatMap((t) => (t.action.kind === "workflow" ? [t.action.workflow] : [])) ?? [],
          })
        : new Hono(),
    )
    // Re-pointing a space's folder moves where its tasks run, so an agent's is asked first (before the spaces routes).
    .route("/api/spaces", tasks ? spaceMovesApproved(tasks, approve) : new Hono())
    .route(
      "/api/spaces",
      spaces && spaceAgents
        ? spaceRoutes(
            spaces.store,
            spaces.folders,
            spaceAgents,
            agents,
            levels,
            async (ids) => {
              await Promise.all([spaceAgents.end(ids), endTerminals(terminals, ids)]);
            },
            descriptions,
            prewarmDocs,
            linkMay,
          )
        : new Hono(),
    )
    .route("/api/spaces", moves ? machineMoveRoutes(moves) : new Hono())
    .route("/api/spaces", spaceAgents ? spaceAgentRoutes(spaceAgents, agents, levels) : new Hono())
    .route(
      "/api/spaces",
      flows && spaces && spaceAgents
        ? spaceWorkflowRoutes(
            runnableWorkflow(
              flows,
              roles,
              (id) => spaceReader(levels, spaces.store, agents, id),
              spaceSession(spaces.store),
            ),
            spaceAgents,
            { flows, spaces: spaces.store, tasks: () => tasks?.list() ?? [] },
          )
        : new Hono(),
    )
    .route(
      "/api/spaces",
      sites && spaceAgents ? siteApiRoutes(sites, (id) => spaceAgents.stateOf(id), linkSites) : new Hono(),
    )
    .route("/api/spaces", spaceSummaries ? spaceSummaryRoutes(spaceSummaries) : new Hono())
    .route("/api/spaces", spaceUsage ? spaceUsageRoutes(spaceUsage) : new Hono())
    .route("/api/reporting", reporting ? reportingRoutes(reporting) : new Hono())
    .route("/api/settings/space-defaults", spaceDefaults ? spaceDefaultsRoutes(spaceDefaults) : new Hono())
    .route("/api/settings/allowed-folders", allowedFolders ? allowedFoldersRoutes(allowedFolders) : new Hono())
    .route("/api/settings/may-embed", mayEmbed ? mayEmbedRoutes(mayEmbed) : new Hono())
    .route("/api/settings/spaces-root", spacesRoot ? spacesRootRoutes(spacesRoot) : new Hono())
    .route("/api/settings/skill-overrides", skillOverrides ? skillOverrideRoutes(skillOverrides) : new Hono())
    .route("/api/settings/resume-after-limit", resumeAfterLimit ? resumeAfterLimitRoutes(resumeAfterLimit) : new Hono())
    .route("/api/settings/agents-across-machines", agentsAcross ? agentsAcrossRoutes(agentsAcross) : new Hono())
    .route("/api/settings/replies", replies ? repliesRoutes(replies) : new Hono())
    .route("/api/settings/shortcuts", shortcuts ? shortcutsRoutes(shortcuts) : new Hono())
    .route("/api/settings/pins", pins && spaces ? pinRoutes(pins, (id) => spaces.store.has(id)) : new Hono())
    .route("/api/hosts", hosts ? hostRoutes(hosts, environments) : new Hono())
    .route("/api/space-levels", spaces ? spaceLevelRoutes(levels, spaces.store) : new Hono())
    .route("/api/environments", environments ? environmentRoutes(environments) : new Hono())
    .route("/api/sharing", machines && shared ? sharingRoutes(shared, machines, asked) : new Hono())
    .route("/api/scheme", schemeRoutes(asked))
    .route(
      "/api/machines",
      machines
        ? machineRoutes(machines, CLIENT_INSTALLER, {
            shared,
            working: atWork,
            ...(updates && { updates }),
            commands,
          })
        : new Hono(),
    )
    .route("/api/handover", handover ? handoverRoutes(handover) : new Hono())
    .route("/api/linked", linked ? linkedRoutes(linked.admin, linked.others) : new Hono())
    .route("/api/taking", linked?.taking ? takingRoutes(linked.taking) : new Hono())
    .route("/api/overview", overview ? overviewRoutes(overview) : new Hono())
    .route("/api/updates", selfUpdates ? updateRoutes(selfUpdates) : new Hono())
    .route(
      "/api/agent-clis",
      spaces ? agentCliRoutes(logins ?? new AgentLogins({ terminals, agents }), spaces.store) : new Hono(),
    )
    .route(
      "/api/claude-accounts",
      accountWatch && spaces
        ? claudeAccountRoutes({
            accounts: (host) => agents.workOn(host)?.accounts,
            watch: accountWatch,
            terminals,
            spaces: () => spaces.store.list(),
            share: accountShare,
          })
        : new Hono(),
    )
    .route("/api/subscriptions", subscriptions ? subscriptionRoutes(subscriptions) : new Hono())
    .route("/api/instructions", instructions ? instructionRoutes(instructions) : new Hono())
    .route(
      "/api/requests",
      tracker && spaces && spaceAgents
        ? requestRoutes(
            {
              tracker,
              spaces: spaces.store,
              spaceAgents,
              agents,
              inbox,
              schedules: tasks,
              limitedUntil,
              linkName: (id) => linked?.others.linkName(id),
            },
            levels,
          )
        : new Hono(),
    )
    .route("/api/daily", daily ? dailyRoutes(daily) : new Hono())
    .route(
      "/api/tasks",
      tasks
        ? taskRoutes(
            tasks,
            approve,
            (id) => tracker?.requestOf(id),
            levels,
            (id) => originOf(agents.get(id)),
          )
        : new Hono(),
    )
    .route("/api/usage", usage ? usageRoutes(usage) : new Hono())
    .route("/api/system", system ? systemRoutes(system) : new Hono())
    .route("/api/speech", speech ? speechRoutes(speech, speechTimings) : new Hono())
    .route(
      "/api/notifications",
      notifications ? notificationRoutes(notifications, (id) => agents.get(id)?.spaceId) : new Hono(),
    )
    .route(
      "/api/activity",
      activityRoutes(
        activity,
        (id) => (spaces ? spaceLogs(id, spaces.store, agents) : new Set()),
        (id) => {
          const agent = agents.get(id);
          return agent ? levels.heard(agent) : levels.heardFrom(activity.originOf(id));
        },
        (origin) => levels.heardFrom(origin),
      ),
    )
    .route(
      "/api/terminals",
      spaces
        ? terminalRoutes(terminals, spaces.store, spaces.folders, agents, (id) => levels.ownOther(agents.get(id)))
        : new Hono(),
    )
    .route("/api/terminals", linkTerminalRoutes(terminals))
    // Unknown API paths must not fall through to the UI's index.html.
    .all("/api/*", (c) => c.json({ error: "not found" }, 404))
    // Spaces' sites, behind the same login; logged out, a page shows the login page at its own address.
    .use("/site/*", fromBrowser(csrf()))
    .use("/site/*", requireSession(auth, { refuse: (c) => loginPage(c, webDist) }))
    .use("/site/:id/*", async (c, next) => {
      const why = spaces?.store.held(c.req.param("id"));
      return why ? c.text(why, 409) : next();
    })
    .route(
      "/site",
      sites && spaceAgents
        ? siteRoutes(
            sites,
            async (id, host) => machineSites?.address(id, host),
            (id, text) => spaceAgents.promptFromSite(id, text),
            (id) => handover?.taker.siteData(id),
          )
        : new Hono(),
    );
  // The workflow editor's page, which its sandboxed frame loads.
  if (flows) app.route("/", flowEditorRoutes());
  if (webDist && existsSync(webDist)) {
    // The built UI, with index.html for any other path so client-side routes work.
    // index.html names the build's files, so a browser never takes it from its cache unasked.
    const onFound = (path: string, c: Context) => {
      if (path.endsWith("index.html")) c.header("cache-control", "no-cache");
    };
    app.use("*", serveStatic({ root: webDist, onFound }));
    app.get("*", serveStatic({ root: webDist, path: "index.html", onFound }));
  }
  return app;
}

/** Refuses a change to a held space, and its files and Site as they're no longer this one's to read. */
const held =
  (spaces?: SpaceStore): MiddlewareHandler =>
  async (c, next) => {
    const why = spaces?.held(c.req.param("id") as string);
    const reads = c.req.method === "GET" || c.req.method === "HEAD";
    return why && !(reads && !/^\/api\/spaces\/[^/]+\/(files|site|git|commands)\b/.test(c.req.path))
      ? c.json({ error: why }, 409)
      : next();
  };

/** The UI's index.html, which shows the login page, as a 401; without the UI, just the 401. */
function loginPage(c: Context, webDist?: string) {
  const index = webDist && join(webDist, "index.html");
  return index && existsSync(index)
    ? c.html(readFileSync(index, "utf8"), 401)
    : c.json({ error: "not logged in" }, 401);
}

/**
 * Ends the terminals of spaces that were deleted, so no terminal is left without a space. If
 * herdr-core can't be reached they're left there, and the spaces are deleted all the same.
 */
export async function endTerminals(terminals: TerminalBackend, spaceIds: Set<string>) {
  try {
    const gone = (await terminals.list()).filter((t) => spaceIds.has(t.spaceId));
    await Promise.all(gone.map((t) => terminals.kill(t.id)));
  } catch (e) {
    console.error("ending a deleted space's terminals:", e);
  }
}

/** The logs of a space and everything in it: every agent recorded there (asleep or gone too); none for a space that's gone. */
function spaceLogs(id: string, spaces: SpaceStore, agents: AgentManager): Set<string> {
  if (!spaces.has(id)) return new Set();
  const ids = spaces.subtree(id);
  return new Set(agents.list().flatMap((s) => (s.spaceId && ids.has(s.spaceId) ? [s.id] : [])));
}
