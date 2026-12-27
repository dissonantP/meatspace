import { ACCOUNTS_OFF, type ClaudeAccount, ClaudeAccountList, LOCAL_HOST } from "@meatspace/shared";
import { useCallback, useState } from "react";
import { api, errorText, postJson } from "../api";
import { LoginDialog } from "../terminals/CliLoginDialog";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { SelectControl } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { CodeBlock } from "../ui/Markdown";
import { Row } from "../ui/Row";
import { RowMark } from "../ui/RowMark";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { useHosts } from "./hosts";
import { Panel } from "./Panel";

const parseAccounts = (body: unknown) => ClaudeAccountList.parse(body);
/** Sign-ins that end within this are said to. */
const SOON_MS = 7 * 24 * 3600_000;

const url = (host: string, path = "") => `/api/claude-accounts${path}?host=${encodeURIComponent(host)}`;

/** What's worth saying of an account after its email. */
function detail({ email, plan, organization, signInEnds }: ClaudeAccount) {
  const left = signInEnds ? Date.parse(signInEnds) - Date.now() : undefined;
  const ends =
    signInEnds && left !== undefined && left < SOON_MS
      ? left <= 0
        ? "sign-in ended"
        : `sign-in ends ${new Date(signInEnds).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
      : undefined;
  // A personal account's organisation is named after its email, which is already there.
  const org = organization?.includes(email) ? undefined : organization;
  const named = plan && plan.charAt(0).toUpperCase() + plan.slice(1);
  return [named, org, ends].filter(Boolean).join(" · ");
}

/** One machine's accounts: the one in use ticked, Switch and Remove on the others, and Add account. */
function HostAccounts({ host }: { host: string }) {
  const { list, error, refresh } = useList(url(host), parseAccounts);
  const [switching, setSwitching] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [removing, setRemoving] = useState<ClaudeAccount>();
  const [adding, setAdding] = useState(false);
  const start = useCallback(() => postJson(url(host, "/add"), {}), [host]);

  const switchTo = async ({ id }: ClaudeAccount) => {
    setSwitching(id);
    setFailed(undefined);
    try {
      await postJson(url(host, `/${id}/switch`), {});
      await refresh();
    } catch (e) {
      setFailed(errorText(e));
    }
    setSwitching(undefined);
  };

  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return <LoadingState />;
  if (list.unsupported)
    return (
      <>
        <Row muted>{list.unsupported}</Row>
        {list.unsupported === ACCOUNTS_OFF && <CodeBlock>meatspace-client claude-accounts on</CodeBlock>}
      </>
    );
  return (
    <>
      {list.accounts.map((account) => (
        <Row
          key={account.id}
          icons={<RowMark on={account.live} glyph="check" label="In use" />}
          title={[account.email, detail(account)].filter(Boolean).join(" · ")}
          actions={
            !account.live && (
              <button
                type="button"
                className="ms-account-switch"
                disabled={!!switching}
                onClick={() => void switchTo(account)}
              >
                {switching === account.id ? "Switching…" : "Switch"}
              </button>
            )
          }
          menu={
            account.live
              ? undefined
              : [{ label: "Remove", icon: "trash", danger: true, onSelect: () => setRemoving(account) }]
          }
        >
          <span className="ms-account">{account.email}</span>{" "}
          <span className="ms-row-detail">{detail(account) && `· ${detail(account)}`}</span>
        </Row>
      ))}
      {failed && <ErrorState message={failed} />}
      <Row icons={<Icon name="plus" />} muted onOpen={() => setAdding(true)}>
        Add account
      </Row>
      {adding && (
        <LoginDialog
          title="Add Claude account"
          start={start}
          onClose={() => {
            setAdding(false);
            void refresh();
          }}
        />
      )}
      {removing && (
        <ConfirmDelete
          name={removing.email}
          verb="Remove"
          onDelete={async () => {
            await api(url(host, `/${removing.id}`), { method: "DELETE" });
            setRemoving(undefined);
            await refresh();
          }}
          onClose={() => setRemoving(undefined)}
        />
      )}
    </>
  );
}

/** Admin › Agent CLIs: the Claude accounts saved on each machine, this one's unless another is picked. */
export function ClaudeAccounts() {
  const [host, setHost] = useState(LOCAL_HOST);
  // A machine reached by a command has no client to do it.
  const machines = (useHosts().list ?? []).filter((h) => h.client);
  return (
    <Panel
      title="Claude accounts"
      aside={
        machines.length > 0 && (
          <div className="ms-accounts-host">
            <SelectControl
              id="claude-accounts-host"
              options={[
                { value: LOCAL_HOST, label: "This machine" },
                ...machines.map((m) => ({ value: m.name, label: m.name })),
              ]}
              value={host}
              onChange={setHost}
            />
          </div>
        )
      }
    >
      <HostAccounts key={host} host={host} />
    </Panel>
  );
}
