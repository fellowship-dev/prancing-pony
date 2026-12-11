import { HttpError, INN_SETTINGS_NOT_KEPT_YET, MOST_AN_ABOUT_SAYS, TINTS, aboutAsOneLine, directory, innSettingsIn, innSettingsKept, innSettingsWereKept, ownerOnly, unlessTheDirectoryRunsOlderCode } from "./caller.ts";
import type { InnSettings } from "./caller.ts";
import type { InnSetting, InnSettingChange, InnSettingsKept } from "../directory.ts";

export const MOST_AN_INN_NAME_SAYS = 60;

type InnAsked = { name?: unknown; about?: unknown; tint?: unknown; paused?: unknown };

const NAME_ASKED = `say name as one line of up to ${MOST_AN_INN_NAME_SAYS} characters, or as null to go back to the inn's INN_NAME setting`;
const ABOUT_ASKED = `say about as one line of up to ${MOST_AN_ABOUT_SAYS} characters, or as null to go back to the inn's INN_ABOUT setting`;
const TINT_ASKED = `say tint as one of ${TINTS.join(", ")}, or as null for ${TINTS[0]}, the Great Hall`;
const PAUSED_ASKED = "say paused as true or false, or as null to go back to the inn's PAUSED setting";

function oneLineOfUpTo(written: unknown, most: number, asked: string): string {
  const line: string = typeof written === "string" ? aboutAsOneLine(written) : "";
  if (!line || line.length > most) throw new HttpError(400, asked);
  return line;
}

const WHAT_EACH_SETTING_KEEPS: Record<InnSetting, (written: unknown) => string> = {
  name: (written: unknown): string => oneLineOfUpTo(written, MOST_AN_INN_NAME_SAYS, NAME_ASKED),
  about: (written: unknown): string => oneLineOfUpTo(written, MOST_AN_ABOUT_SAYS, ABOUT_ASKED),
  tint: (written: unknown): string => {
    if (!(TINTS as readonly unknown[]).includes(written)) throw new HttpError(400, TINT_ASKED);
    return String(written);
  },
  paused: (written: unknown): string => {
    if (typeof written !== "boolean") throw new HttpError(400, PAUSED_ASKED);
    return String(written);
  },
};

const changesAsked = (asked: InnAsked): InnSettingChange[] => (Object.keys(WHAT_EACH_SETTING_KEEPS) as InnSetting[])
  .filter((setting: InnSetting): boolean => asked[setting] !== undefined)
  .map((setting: InnSetting): InnSettingChange => ({ setting, value: asked[setting] === null ? null : WHAT_EACH_SETTING_KEEPS[setting](asked[setting]) }));

export async function setInn(env: Env, auth: Auth, asked: InnAsked = {}): Promise<InnSettings> {
  ownerOnly(auth);
  const changes: InnSettingChange[] = changesAsked(asked);
  const kept: InnSettingsKept = changes.length
    ? innSettingsWereKept(env, await unlessTheDirectoryRunsOlderCode((): Promise<InnSettingsKept> => directory(env).setInnSettings(changes), INN_SETTINGS_NOT_KEPT_YET))
    : await innSettingsKept(env);
  return innSettingsIn(env, kept);
}
