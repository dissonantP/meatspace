import { HttpsOrigin, MayEmbedSetting } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Switch, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/settings/may-embed";
const TITLE = "Websites that may embed Meatspace";
const parse = (body: unknown) => MayEmbedSetting.parse(body);

/** The other websites that may show Meatspace inside their pages, saved at once as they change. */
export function EmbeddingPanel() {
  const { list, error, refresh } = useList(URL, parse);
  const [removing, setRemoving] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const put = async (change: Partial<MayEmbedSetting>) => {
    await putJson(URL, change);
    await refresh();
  };
  const save = (origins: string[]) => put({ origins });
  const allowAnyone = async (anyone: boolean) => {
    setProblem(undefined);
    await put({ anyone }).catch((e) => setProblem(errorText(e)));
  };
  const remove = async () => {
    await save(list?.origins.filter((o) => o !== removing) ?? []);
    setRemoving(undefined);
  };
  return (
    <>
      <Panel
        title={TITLE}
        aside={
          <InfoCard label={TITLE}>
            These websites can show Meatspace in a frame on their pages, or every website when any website may. A page
            that frames Meatspace can trick you into clicking in it. The Sites of spaces on this machine always can.
          </InfoCard>
        }
      >
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !list ? (
          <LoadingState />
        ) : (
          <>
            <Switch label="Any website may embed Meatspace" checked={list.anyone} onChange={allowAnyone} />
            {problem && <ErrorState message={problem} />}
            <AddWebsite origins={list.origins} onAdd={(origin) => save([...list.origins, origin])} />
            {!list.anyone && !list.origins.length && <EmptyState label="No other websites" />}
            <div className="ms-whole-rows">
              {list.origins.map((origin) => (
                <Row
                  key={origin}
                  icons={<Icon name="globe" />}
                  title={origin}
                  menu={[{ label: "Remove", icon: "trash", danger: true, onSelect: () => setRemoving(origin) }]}
                >
                  {origin}
                </Row>
              ))}
            </div>
          </>
        )}
      </Panel>
      {removing && (
        <ConfirmDelete name={removing} verb="Remove" onDelete={remove} onClose={() => setRemoving(undefined)} />
      )}
    </>
  );
}

type AddProps = { origins: string[]; onAdd: (origin: string) => Promise<void> };

function AddWebsite({ origins, onAdd }: AddProps) {
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const add = async () => {
    const origin = HttpsOrigin.safeParse(typed);
    if (!origin.success)
      return setProblem("Enter only the https address, without a path, like https://notes.example.com");
    if (origins.includes(origin.data)) return setProblem("Already on the list");
    setSaving(true);
    try {
      await onAdd(origin.data);
      setTyped("");
    } catch (e) {
      setProblem(errorText(e));
    }
    setSaving(false);
  };
  return (
    <form
      className="ms-add-row"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <TextField
        label="Add website"
        inputMode="url"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="https://"
        value={typed}
        error={problem}
        onChange={(e) => {
          setTyped(e.target.value);
          setProblem(undefined);
        }}
      />
      <button type="submit" disabled={!typed.trim() || saving}>
        Add
      </button>
    </form>
  );
}
