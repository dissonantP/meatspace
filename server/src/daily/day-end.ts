import { editSettings, loadSettings } from "../settings";

/** The hour the user's day ends at, in settings.json. */
export class DayEndSetting {
  constructor(private readonly configDir: string) {}

  get(): number {
    return loadSettings(this.configDir).dayEndsAt;
  }

  set(hour: number) {
    editSettings(this.configDir, (raw) => {
      raw.dayEndsAt = hour;
    });
  }
}
