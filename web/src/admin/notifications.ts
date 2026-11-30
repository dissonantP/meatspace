import { NotificationSettings, type NotificationSettingsChange } from "@meatspace/shared";
import { api, patchJson, postJson } from "../api";

/** Admin › Notifications' calls (see the server's notify/routes.ts). */

const BASE = "/api/notifications";

export const getNotifications = async () => NotificationSettings.parse(await (await api(BASE)).json());
export const changeNotifications = async (change: NotificationSettingsChange) =>
  NotificationSettings.parse(await (await patchJson(BASE, change)).json());
export const testPushover = () => postJson(`${BASE}/pushover/test`, {});
