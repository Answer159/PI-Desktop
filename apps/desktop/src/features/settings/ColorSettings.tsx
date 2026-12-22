import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BUILTIN_THEME_PREFERENCES, type AppSettings, type ThemeColorScheme } from "@pi-desktop/shared";
import { Button, Input, SegmentedControl } from "../../components/ui";
import { SettingsMenuSelect } from "../../components/settings/SettingsMenuSelect";
import { SettingsRow } from "./primitives";
import { fields, presets, savePalette, usePalettes, validPalette } from "./palette";
import "./colors.css";

function ColorField({ label, value, change }: {
  label: string; value: string; change: (color: string) => void;
}) {
  const { t } = useTranslation("appearance");
  const [draft, setDraft] = useState<string>();
  const commit = (text: string) => {
    const next = "#" + text.replace(/^#/, "").toLowerCase();
    if (next !== value) change(next);
    setDraft(undefined);
  };
  return <div className="palette-color">
    <Input type="color" value={value} aria-label={label} onChange={event => change(event.currentTarget.value)} />
    <Input className="palette-hex" aria-label={t("hex", { label })} maxLength={7}
      value={draft ?? value.toUpperCase()} onChange={event => setDraft(event.currentTarget.value)}
      onFocus={event => event.currentTarget.select()}
      onBlur={event => commit(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(event.currentTarget.value);
        } else if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(undefined);
        }
      }} />
  </div>;
}

function PaletteRows({ mode }: { mode: ThemeColorScheme }) {
  const { t } = useTranslation("appearance");
  const { colors, temporary } = usePalettes();
  const options = presets(mode);
  const current = colors[mode] ?? options.default;
  const active = Object.keys(options).find(key => fields.every(field => current[field] === options[key][field]));
  const [invalid, setInvalid] = useState(false);
  const select = (id: string) => {
    setInvalid(false);
    savePalette(mode, id === "default" ? undefined : options[id]);
  };
  return <>
    <SettingsRow title={t("palette")} detail={t(mode)}>
      <div className="palette-actions">
        {colors[mode] && <Button type="button" variant="ghost" size="sm" onClick={() => select("default")}>
          {t("reset")}
        </Button>}
        <SettingsMenuSelect label={t("palette")} value={active ?? "custom"} onChange={select}
          leading={<span className="palette-dot" style={{ backgroundColor: current.accent }} />}
          options={[
            ...Object.keys(options).map(id => ({ id, label: t(id) })),
            ...(!active ? [{ id: "custom", label: t("custom"), disabled: true }] : []),
          ]}/>
      </div>
    </SettingsRow>
    {fields.map(field => <SettingsRow key={field} title={t(field)}>
      <ColorField label={t(field)} value={current[field]} change={color => {
        const next = { ...current, [field]: color };
        const valid = validPalette(mode, next);
        setInvalid(!valid);
        if (valid) savePalette(mode, next);
      }}/>
    </SettingsRow>)}
    {invalid && <p className="palette-message" role="alert">{t("contrast")}</p>}
    {temporary && <p className="palette-message" role="status">{t("temporary")}</p>}
  </>;
}

export function ColorSettings({ theme, saveSettings }: {
  theme: AppSettings["theme"];
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const names = { system: t("settings.themeSystem"), dark: t("settings.themeDark"), light: t("settings.themeLight") };
  const [light, setLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: light)");
    const update = () => setLight(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const mode = theme === "light" || theme === "dark" ? theme : light ? "light" : "dark";
  const plugin = theme.startsWith("plugin:");
  return <>
    <SettingsRow title={t("appearance:mode")} detail={plugin ? t("appearance:plugin") : undefined}>
      <SegmentedControl className="color-modes" itemClassName="color-mode"
        label={t("appearance:mode")} value={theme}
        onChange={value => void saveSettings({ theme: value })}
        options={BUILTIN_THEME_PREFERENCES.map(value => ({
          value, label: <span className="mode-preview" data-mode={value} role="img"
            aria-label={names[value]} title={names[value]} />,
        }))}/>
    </SettingsRow>
    {!plugin && <PaletteRows mode={mode} key={mode}/>}
  </>;
}
