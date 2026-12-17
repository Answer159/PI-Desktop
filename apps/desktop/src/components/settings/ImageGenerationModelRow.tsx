import { useTranslation } from "react-i18next";
import type {
  AppSettings, IagentImageSelection, IagentStatus, ImageGenerationBinding, ProviderPublic,
} from "@pi-desktop/shared";
import { imageGenerationBindingAvailable, imageGenerationPickerCandidates } from "./image-generation-default";
import { SettingsMenuSelect } from "./SettingsMenuSelect";

type Choice = ImageGenerationBinding | IagentImageSelection | null;
function optionId(choice: Choice) {
  if (!choice) return "auto";
  return "groupId" in choice
    ? JSON.stringify(["mixai", choice.accountId, choice.groupId, choice.model])
    : JSON.stringify(["provider", choice.providerId, choice.modelId.toLowerCase()]);
}

export function ImageGenerationModelRow({
  settings, providers, discovered, status, busy, onChange,
}: {
  settings: AppSettings;
  providers: ProviderPublic[];
  discovered: ImageGenerationBinding[];
  status?: IagentStatus;
  busy: boolean;
  onChange: (binding: Choice) => void;
}) {
  const { t } = useTranslation();
  const account = status?.sync !== "expired" && status?.account;
  const pinned = settings.iagentImageGeneration;
  // Older versions could store both. Show the effective binding until the next choice.
  const current = settings.imageGeneration ?? (pinned && pinned.groupId < 0 ? pinned : null);
  const options: { id: string; label: string; choice: Choice; disabled?: boolean }[] = [
    { id: "auto", label: t("settings.iagent.imageAuto"), choice: null },
  ];
  if (account) {
    for (const image of status?.imageModels ?? []) {
      const choice = { accountId: account.id, groupId: image.groupId, model: image.model };
      options.push({ id: optionId(choice), label: `${image.group} · ${image.model}`, choice });
    }
  }
  const candidates = imageGenerationPickerCandidates(
    settings.imageGenerationModels, settings.imageGeneration, providers, discovered,
  );
  for (const choice of candidates) {
    const provider = providers.find(row => row.id === choice.providerId);
    if (!provider?.enabled || !provider.baseUrl || provider.managedBy === "iagent") continue;
    const available = imageGenerationBindingAvailable(provider, choice.modelId) ||
      discovered.some(row => optionId(row) === optionId(choice));
    if (available) options.push({
      id: optionId(choice), label: `${provider.name} · ${choice.modelId}`, choice,
    });
  }
  const value = optionId(current);
  const match = options.find(option => option.id === value);
  const unavailable = !!current && !match;
  if (current && unavailable) {
    const model = "model" in current ? current.model : current.modelId;
    options.push({ id: value, label: `${model} · ${t("settings.iagent.imageUnavailable")}`,
      choice: current, disabled: true });
  }
  const hint = unavailable ? "settings.imageModelUnavailable" :
    options.length === 1 ? "settings.iagent.imageEmpty" : "settings.iagent.imageHint";
  return (
    <div className="settings-row model-default-row model-image-row">
      <div className="settings-row-copy model-default-copy">
        <div className="settings-row-title model-default-label">{t("settings.imageModel")}</div>
        <div className="settings-row-detail" role="status">
          {current && match ? match.label : t(hint)}
        </div>
      </div>
      <SettingsMenuSelect className="model-image-selector settings-model-select"
        label={t("settings.imageModel")} value={value} options={options} busy={busy}
        onChange={id => {
          const selected = options.find(option => option.id === id);
          if (selected && !selected.disabled) onChange(selected.choice);
        }}
      />
    </div>
  );
}
