import type { PushDevice } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../api";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Switch } from "../ui/Field";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { day } from "../ui/time";
import { Panel } from "./Panel";
import {
  type OwnDevice,
  ownListedSubscription,
  pushDevices,
  pushSupported,
  removePushDevice,
  testPush,
  turnPushOff,
  turnPushOn,
} from "./push";
import { TestRow } from "./TestRow";

/**
 * Push in Admin › Notifications: its switch and test on this device, then every device with push
 * on, any of which can be removed (e.g. a lost one). `onChange` follows any change to the list.
 */
export function PushPanels({ onChange }: { onChange: () => void }) {
  const supported = pushSupported();
  const [devices, setDevices] = useState<PushDevice[]>();
  const [own, setOwn] = useState<OwnDevice>();
  /** Why the list didn't load; until it does, this device's state isn't known either. */
  const [loadError, setLoadError] = useState<string>();
  /** Why the last change didn't go. */
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState<PushDevice>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const list = await pushDevices();
      setOwn(supported ? await ownListedSubscription(list) : null);
      setDevices(list);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [supported]);
  useEffect(() => void load(), [load]);

  /** Runs a change, then reloads the list (and tells the section); a failure shows under the switch. */
  const change = async (run: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await run();
    } catch (e) {
      setError(errorText(e));
    }
    await refresh();
  };
  /** Loads the list again, and tells the section, whose warning counts the devices. */
  const refresh = async () => {
    await load();
    onChange();
  };
  const toggle = (on: boolean) => change(async () => (on ? turnPushOn() : own && turnPushOff(own.sub)));
  const remove = (d: PushDevice) => (own?.id === d.id ? turnPushOff(own.sub) : removePushDevice(d.id));

  if (loadError)
    return (
      <Panel title="This device">
        <ErrorState message={loadError} onRetry={() => void load()} />
      </Panel>
    );
  return (
    <>
      <Panel title="This device">
        {!supported ? (
          <EmptyState label="This browser can't get push notifications here" />
        ) : own === undefined ? (
          <LoadingState />
        ) : (
          <>
            <Switch label="Push notifications" checked={!!own} onChange={(on) => void toggle(on)} />
            {own && <TestRow send={() => testPush(own.sub)} />}
          </>
        )}
        {error && <ErrorState message={error} />}
      </Panel>
      <Panel title="Devices with push">
        {!devices ? (
          <LoadingState />
        ) : devices.length ? (
          byOwnThenNewest(devices, own?.id).map((d) => (
            <Row
              key={d.id}
              title={d.name}
              actions={<DeviceTail device={d} own={own?.id === d.id} />}
              menu={[{ label: "Remove", icon: "trash", danger: true, onSelect: () => setRemoving(d) }]}
            >
              {d.name}
            </Row>
          ))
        ) : (
          <EmptyState label="No device has push on" />
        )}
      </Panel>
      {removing && (
        <ConfirmDelete
          name={removing.name}
          verb="Remove"
          onDelete={async () => {
            await remove(removing);
            setRemoving(undefined);
            await refresh();
          }}
          onClose={() => setRemoving(undefined)}
        />
      )}
    </>
  );
}

/** This device first, then the newest, so a stale forgotten one sinks to the bottom. */
const byOwnThenNewest = (devices: PushDevice[], ownId?: string) =>
  devices.toSorted(
    (a, b) => Number(b.id === ownId) - Number(a.id === ownId) || (b.added ?? "").localeCompare(a.added ?? ""),
  );

/** After a device's name: this device, or when it was added, which tells same-named ones apart. */
function DeviceTail({ device, own }: { device: PushDevice; own: boolean }) {
  const tail = own ? "this device" : device.added && day(device.added);
  return tail ? <span className="ms-row-detail ms-row-tail">· {tail}</span> : null;
}
