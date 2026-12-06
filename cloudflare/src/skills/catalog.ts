import defaults from "../../../skills/web-monitor/defaults.json";
import catalog from "../../../skills/catalog.json";
import type { GroupConfig } from "../groups/types";

export const NOTIFICATION_SKILLS = catalog.map(skill => ({ ...defaults, ...skill }));
export const findSkill = (id: string) => NOTIFICATION_SKILLS.find(skill => skill.id === id);

export type MonitorSource = { url: string; name: string };
export const YDS_SOURCES: MonitorSource[] = findSkill("yds")?.officialSources ?? [];

export function monitorSources(config: GroupConfig): MonitorSource[] {
  const names: Record<string, string | undefined> = findSkill(config.templateId || "")?.sourceNames ?? {};
  return config.sources.map(({ url }) => ({ url, name: names[url] || url }));
}
