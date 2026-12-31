import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, SettingsToggle, cx } from "../../components/ui";
import { SettingsMenuSelect } from "../../components/settings/SettingsMenuSelect";
import { IconPlus, IconSmartphone, IconWifi } from "../../components/icons";
import { formatUpdated } from "../../lib/project-archive";
import { SettingsCard, SettingsRow } from "../settings/primitives";
import { CopyButton, LanPairDialog } from "./LanPairDialog";
import { LAN_DEFAULT_PORT, useLanWebUiAdmin } from "./use-lan-webui-admin";

export function LanWebUiSection() {
  const { t, i18n } = useTranslation("lan");
  const { view, busy, error, loadFailed, run, refresh, clearError } = useLanWebUiAdmin();
  const [preferredAddress, setPreferredAddress] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [protocol, setProtocol] = useState<"http" | "https">();
  const transport = protocol ?? view?.transport ?? "https";
  const [port, setPort] = useState(String(LAN_DEFAULT_PORT));
  const [portError, setPortError] = useState(false);
  const [pairing, setPairing] = useState<ReadonlySet<string> | null>(null);
  const [grant, setGrant] = useState<"standard" | "controls" | "modes">("standard");
  const pairingGrant = useRef(grant);
  const portErrorId = useId();
  const addDeviceRef = useRef<HTMLButtonElement>(null);
  const restoreAddFocus = useRef(false);

  const running = view?.running === true;
  const enabled = view?.enabled ?? running;
  const interfaces = view?.interfaces ?? [];
  const selectedAddress = interfaces.find(item => item.address === (preferredAddress || view?.address))?.address;
  const address = running ? view?.address
    : selectedAddress ? interfaces.find((entry) => entry.address === selectedAddress)?.address : interfaces[0]?.address;
  const localOnly = address === "127.0.0.1";
  const temporary = !localOnly && (running ? view?.transport : transport) === "http";
  const paired = pairing && !busy && view?.code === null && view.devices.some((entry) => !pairing.has(entry.id));

  useEffect(() => {
    if (view?.address && view.interfaces.some(item => item.address === view.address)) setPreferredAddress(view.address);
    if (view?.port) setPort(String(view.port));
  }, [view?.address, view?.port]);

  useEffect(() => {
    if (pairing && (!running || paired)) setPairing(null);
  }, [paired, pairing, running]);

  useEffect(() => {
    if (pairing || busy || !restoreAddFocus.current) return;
    restoreAddFocus.current = false;
    addDeviceRef.current?.focus({ preventScroll: true });
  }, [busy, pairing]);

  const close = () => {
    clearError();
    setPairing(null);
  };
  const start = () => {
    const parsed = Number(port);
    const invalid = !Number.isInteger(parsed) || parsed < 1024 || parsed > 65535;
    setPortError(invalid);
    if (!invalid && address) void run({ kind: "start", address, port: parsed, transport: temporary ? "http" : "https" });
  };
  const toggle = () => {
    if (enabled) void run({ kind: "stop" });
    else start();
  };

  const errorText = error ? t(`lan:errors.${error}`, { defaultValue: t("lan:errors.FAILED") }) : null;
  const portErrorText = portError ? t("lan:errors.INVALID_PORT") : error === "PORT_IN_USE" ? errorText : null;
  const time = (ts: number) => formatUpdated(ts, i18n.language);
  const status = loadFailed ? t("statusUnavailable") : !view ? t("statusLoading")
    : running ? t("statusOn", { count: view.devices.length }) : enabled ? t("statusNotRunning") : t("statusOff");

  if (!enabled && !expanded && !loadFailed && !error) {
    return (
      <SettingsCard title={t("offlineTitle")} caption={t("offlineHelp")}>
        <SettingsRow title={t("offlineOption")}>
          <Button size="sm" aria-expanded={false} onClick={() => setExpanded(true)}>{t("offlineOpen")}</Button>
        </SettingsRow>
      </SettingsCard>
    );
  }
  return (
    <>
      <SettingsCard title={t("title")} caption={t("caption")} action={!enabled && !loadFailed && !error && (
        <Button size="sm" variant="ghost" aria-expanded onClick={() => setExpanded(false)}>{t("close")}</Button>
      )}>
        {!running && temporary && <p className="lan-address-hint">{t("httpHelp")}</p>}
        {!running && !localOnly && view && (
          <SettingsRow title={t("transport")} description={temporary ? undefined : t("httpsHelp")}>
            <SettingsMenuSelect label={t("transport")} value={transport} disabled={busy || enabled}
              options={[{ id: "http", label: t("http") }, { id: "https", label: t("https") }]}
              onChange={value => { setProtocol(value === "http" ? "http" : "https"); clearError(); }} />
          </SettingsRow>
        )}
        <SettingsRow
          title={t("enable")}
          description={t(temporary ? "temporaryHelp" : "enableHelp")}
          detail={(
            <span className="lan-status" role="status">
              <span className={cx("settings-remote-host-pulse", running && !loadFailed && "is-online")} aria-hidden="true" />
              {status}
            </span>
          )}
        >
          {loadFailed && !view ? (
            <Button type="button" size="sm" onClick={refresh}>{t("retry")}</Button>
          ) : (
            <SettingsToggle checked={enabled} label={t("enable")} busy={busy} disabled={!view || (!enabled && !address)} onChange={toggle} />
          )}
        </SettingsRow>

        {running && view?.origin ? (
          <div className="lan-address">
            <span className="lan-address-icon" aria-hidden="true"><IconWifi size={18} /></span>
            <div className="lan-address-copy">
              <div className="lan-address-label">{t("address")}</div>
              <code className="lan-address-url">{view.origin}</code>
              <div className="lan-address-hint">{t(localOnly ? "loopbackHint" : temporary ? "httpHelp" : "addressHint")}</div>
            </div>
            <CopyButton text={view.origin} />
          </div>
        ) : view ? (
          <>
            <SettingsRow nested title={t("network")} description={t("networkHelp")}>
              <SettingsMenuSelect
                label={t("network")}
                value={address ?? ""}
                disabled={busy || !interfaces.length}
                options={interfaces.map((entry) => ({
                  id: entry.address,
                  label: `${entry.address} · ${entry.address === "127.0.0.1" ? t("localOnly") : entry.name}`,
                }))}
                onChange={(next) => { setPreferredAddress(next); clearError(); }}
              />
            </SettingsRow>
            <SettingsRow nested title={t("port")}>
              <Input
                className={cx("lan-port-input", !!portErrorText && "is-invalid")}
                aria-label={t("port")}
                aria-invalid={!!portErrorText || undefined}
                aria-describedby={portErrorText ? portErrorId : undefined}
                inputMode="numeric"
                value={port}
                disabled={busy}
                onChange={(event) => {
                  setPortError(false);
                  clearError();
                  setPort(event.target.value.replace(/\D/g, "").slice(0, 5));
                }}
              />
            </SettingsRow>
          </>
        ) : null}

        {running && view?.directoryLink && (
          <>
            <SettingsRow nested title={t("discovery")} detail={t("discoveryHint")}>
              <SettingsToggle label={t("discovery")} busy={busy} checked={!!view.nearby}
                onChange={() => void run({ kind: "discovery", enabled: !view.nearby })} />
            </SettingsRow>
            {view.nearby && (
              <div className="lan-address-hint" role="status">
                {t(view.nearby.length ? "nearby" : "searching")}
                {view.nearby.map(url => (
                  <SettingsRow nested key={url} title={url}>
                    <CopyButton text={url} />
                  </SettingsRow>
                ))}
              </div>
            )}
          </>
        )}
        {running && view?.caFingerprint && (
          <SettingsRow nested title={t("certificate")} description={t("certificateHelp")}>
            <Button disabled={busy} size="sm" onClick={() => void run({ kind: "exportCa" })}>{t("exportCa")}</Button>
          </SettingsRow>
        )}
        {running && view?.caFingerprint && (
          <code className="lan-address-url">SHA-256 · {view.caFingerprint}</code>
        )}
        {running && !localOnly && !temporary ? <p className="lan-address-hint">{t("networkHint")}</p> : null}
        {!pairing && (portErrorText || errorText) ? (
          <p id={portErrorId} className="lan-error" role="alert">{portErrorText || errorText}</p>
        ) : null}
        {enabled && !running ? (
          <Button type="button" size="sm" disabled={busy || !address} onClick={start}>{t("retry")}</Button>
        ) : null}
      </SettingsCard>

      {running && view ? (
        <SettingsCard
          title={t("devices")}
          action={(
            <Button ref={addDeviceRef} type="button" variant="primary" disabled={busy} onClick={() => {
              clearError();
              restoreAddFocus.current = true;
              setPairing(new Set(view.devices.map((entry) => entry.id)));
              pairingGrant.current = temporary ? "standard" : grant;
              void run({ kind: "issueCode", grant: pairingGrant.current });
              setGrant("standard");
            }}>
              <IconPlus size={14} aria-hidden="true" />
              {t("addDevice")}
            </Button>
          )}
        >
          {temporary ? <p className="lan-address-hint">{t("httpGrant")}</p> : <SettingsRow nested title={t("grantTitle")} description={t("grantHelp")}>
            <SettingsMenuSelect label={t("grantTitle")} value={grant} disabled={busy || !!pairing}
              options={(["standard", "controls", "modes"] as const).map(id => ({ id, label: t(id) }))}
              onChange={id => setGrant(id === "modes" || id === "controls" ? id : "standard")} />
          </SettingsRow>}
          {view.devices.length ? (
            <ul className="lan-devices" role="list" aria-label={t("devices")}>
              {view.devices.map((entry) => (
                <li key={entry.id} className="lan-device">
                  <span className="lan-device-icon" aria-hidden="true"><IconSmartphone size={16} /></span>
                  <div className="lan-device-copy">
                    <div className="lan-device-name">{entry.label}</div>
                    <div className="lan-device-meta">{t("activeAt", { time: time(entry.lastActiveAt) })}</div>
                  </div>
                  <div className="lan-device-actions">
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void run({ kind: "revoke", id: entry.id })}>{t("remove")}</Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="lan-devices-empty" role="status">
              <IconSmartphone size={18} aria-hidden="true" />
              {t("noDevices")}
            </div>
          )}
        </SettingsCard>
      ) : null}

      {pairing && !paired && view?.origin ? (
        <LanPairDialog
          origin={view.origin}
          temporary={temporary}
          directoryLink={view.directoryLink ?? null}
          code={view.code}
          busy={busy}
          error={errorText}
          issueCode={() => void run({ kind: "issueCode", grant: pairingGrant.current })}
          onClose={close}
        />
      ) : null}
    </>
  );
}
