import { Button } from "open-design-ui/button";
import { IconButton } from "open-design-ui/icon-button";
import { useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  gameGenres,
  gameSettings,
  gameStyles,
  type GameGenre,
  type GameSetting,
  type GameStyle,
} from "../../../shared/game-contract";
import { Popover } from "../components/ui/Popover";
import { useI18n } from "@/shell/i18n";
import { RemixIcon } from "../icons/RemixIcons";
import {
  genreFigures,
  genreLabels,
  genrePlaceholders,
  settingCovers,
  settingLabels,
  styleCovers,
  styleLabels,
} from "./gameCatalog";

/** Composer option pickers, as in OpenGame's game composer top bar. */
type ComposerMenu = "game-genre" | "game-style" | "game-setting" | "game-orientation";

type GameComposerProps = {
  mode: "hero" | "dock";
  genre: GameGenre | null;
  setGenre: (value: GameGenre | null) => void;
  style: GameStyle | null;
  setStyle: (value: GameStyle | null) => void;
  setting: GameSetting | null;
  setSetting: (value: GameSetting | null) => void;
  orientation: "landscape" | "portrait";
  pickOrientation: (value: "landscape" | "portrait") => void;
  multiplayer: boolean;
  setMultiplayer: (value: boolean) => void;
  playableAd: boolean;
  setPlayableAd: (value: boolean) => void;
  adBuild: boolean;
  prompt: string;
  setPrompt: (value: string) => void;
  brief: string;
  submitting: boolean;
  submit: () => Promise<void>;
  cloudHostedGames: boolean;
  setToggled: Dispatch<SetStateAction<boolean | null>>;
  expanded: boolean;
  setFocused: (value: boolean) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  dockInput: RefObject<HTMLTextAreaElement | null>;
};

export function GameComposer({
  mode,
  genre,
  setGenre,
  style,
  setStyle,
  setting,
  setSetting,
  orientation,
  pickOrientation,
  multiplayer,
  setMultiplayer,
  playableAd,
  setPlayableAd,
  adBuild,
  prompt,
  setPrompt,
  brief,
  submitting,
  submit,
  cloudHostedGames,
  setToggled,
  expanded,
  setFocused,
  input,
  dockInput,
}: GameComposerProps) {
  const { t } = useI18n();
  const [openMenu, setOpenMenu] = useState<ComposerMenu | null>(null);
  const renderArtPicker = ({
    menuKey,
    fallbackIcon,
    label,
    clearLabel,
    selectedId,
    items,
    labels,
    covers,
    onSelect,
  }: {
    menuKey: Exclude<ComposerMenu, "game-orientation">;
    fallbackIcon: string;
    label: string;
    clearLabel: string;
    selectedId: string | null;
    items: readonly string[];
    labels: Record<string, string>;
    covers: Record<string, string | null>;
    onSelect: (id: string | null) => void;
  }) => {
    const key = menuKey;
    const open = openMenu === key;
    const selectedCover = selectedId ? covers[selectedId] : null;
    const figure = menuKey === "game-genre" || undefined;
    return (
      <Popover
        open={open}
        onOpenChange={(next) => setOpenMenu(next ? key : null)}
        side="top"
        align="start"
        aria-label={t(label)}
        className="om-sa-mode-popover"
        trigger={
          <Button
            variant="plain"
            type="button"
            className="om-sa-composer-top-pill"
            data-menu={menuKey}
            data-active={Boolean(selectedId) || open || undefined}
            data-open={open || undefined}
          >
            <span key={selectedId ?? "any"} className="om-sa-pill-swap">
              {selectedCover ? (
                <img
                  className="om-sa-game-pill-thumb"
                  data-genre-figure={figure}
                  src={selectedCover}
                  alt=""
                />
              ) : (
                <RemixIcon name={fallbackIcon} size={13} />
              )}
              <span className="om-sa-composer-top-pill-label">
                {selectedId ? t(labels[selectedId]) : t(label)}
              </span>
            </span>
            <RemixIcon name="arrow-down-s-line" size={14} className="om-sa-pill-chevron" />
          </Button>
        }
      >
        <div className="om-sa-mode-menu">
          <div className="om-sa-mode-menu-head">
            <span className="om-sa-popover-label">{t(label)}</span>
            {selectedId && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-popover-pill"
                onClick={() => {
                  onSelect(null);
                  setOpenMenu(null);
                }}
              >
                {t(clearLabel)}
              </Button>
            )}
          </div>
          <div className="om-sa-game-art-grid" role="group" aria-label={t(label)}>
            {items.map((id) => {
              const active = selectedId === id;
              const cover = covers[id];
              return (
                <Button
                  key={id}
                  variant="plain"
                  type="button"
                  className="om-sa-game-art-option"
                  aria-pressed={active}
                  data-active={active || undefined}
                  onClick={() => {
                    onSelect(active ? null : id);
                    setOpenMenu(null);
                  }}
                >
                  {cover ? (
                    <img src={cover} data-genre-figure={figure} alt="" />
                  ) : (
                    <span className="om-sa-game-art-fallback" aria-hidden="true">
                      <RemixIcon name={fallbackIcon} size={18} />
                    </span>
                  )}
                  <span>{t(labels[id])}</span>
                </Button>
              );
            })}
          </div>
        </div>
      </Popover>
    );
  };

  const renderOrientationPicker = () => {
    const key = "game-orientation";
    const open = openMenu === key;
    return (
      <Popover
        open={open}
        onOpenChange={(next) => setOpenMenu(next ? key : null)}
        side="top"
        align="start"
        aria-label={t("Screen layout")}
        className="om-sa-mode-popover om-sa-game-choice-popover"
        trigger={
          <Button
            variant="plain"
            type="button"
            className="om-sa-composer-top-pill"
            data-menu="game-orientation"
            data-active
            data-open={open || undefined}
            aria-haspopup="listbox"
            aria-expanded={open}
          >
            <span key={orientation} className="om-sa-pill-swap">
              <RemixIcon
                name={orientation === "portrait" ? "smartphone-line" : "computer-line"}
                size={13}
              />
              <span className="om-sa-composer-top-pill-label">
                {t(orientation === "portrait" ? "Portrait" : "Landscape")}
              </span>
            </span>
            <RemixIcon name="arrow-down-s-line" size={14} className="om-sa-pill-chevron" />
          </Button>
        }
      >
        <div className="om-sa-mode-menu">
          <div className="om-sa-mode-menu-head">
            <span className="om-sa-popover-label">{t("Screen layout")}</span>
          </div>
          <div className="om-sa-game-choice-list" role="listbox" aria-label={t("Screen layout")}>
            {[
              {
                id: "landscape" as const,
                label: "Landscape",
                ratio: "16:9",
                description: "Desktop & widescreen browser play",
              },
              {
                id: "portrait" as const,
                label: "Portrait",
                ratio: "9:16",
                description: "Mobile & one-thumb vertical play",
              },
            ].map((item) => {
              const selected = orientation === item.id;
              return (
                <Button
                  key={item.id}
                  variant="plain"
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-active={selected || undefined}
                  className="om-sa-game-choice-row"
                  onClick={() => {
                    pickOrientation(item.id);
                    setOpenMenu(null);
                  }}
                >
                  <span className="om-sa-game-choice-visual" aria-hidden="true">
                    <span className="om-sa-ratio-glyph" data-ratio={item.ratio} />
                  </span>
                  <span className="om-sa-game-choice-copy">
                    <span className="om-sa-game-choice-title">
                      <strong>{t(item.label)}</strong>
                      <small>{item.ratio}</small>
                    </span>
                    <span>{t(item.description)}</span>
                  </span>
                  <span className="om-sa-game-choice-check" aria-hidden="true">
                    {selected && <RemixIcon name="check-line" size={15} />}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      </Popover>
    );
  };

  return (
    <div
      className="om-game-composer"
      data-mode={mode}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {mode === "dock" && (
        <IconButton
          variant="ghost"
          className="motion-icon-button om-game-dock-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? t("Collapse") : t("Expand")}
          onClick={() => {
            setToggled(!expanded);
            if (expanded) {
              setFocused(false);
              setOpenMenu(null);
              dockInput.current?.blur();
            }
          }}
          icon={
            <RemixIcon
              name="arrow-down-s-line"
              className={expanded ? undefined : "rotate-180"}
              size={18}
            />
          }
        />
      )}
      <div
        className="om-game-input"
        onFocus={() => {
          if (mode !== "dock") return;
          setFocused(true);
          setToggled((current) => (current === false ? null : current));
        }}
      >
        <div
          className="om-sa-composer-top-bar"
          role="group"
          aria-label={t("Game studio options")}
          data-collapsed={mode === "dock" && !expanded}
        >
          {renderArtPicker({
            menuKey: "game-genre",
            fallbackIcon: "gamepad-line",
            label: "Genre",
            clearLabel: "Any genre",
            selectedId: genre,
            items: gameGenres,
            labels: genreLabels,
            covers: genreFigures,
            onSelect: (id) => setGenre(id as GameGenre | null),
          })}
          {renderArtPicker({
            menuKey: "game-style",
            fallbackIcon: "brush-line",
            label: "Art style",
            clearLabel: "Any style",
            selectedId: style,
            items: gameStyles,
            labels: styleLabels,
            covers: styleCovers,
            onSelect: (id) => setStyle(id as GameStyle | null),
          })}
          {renderArtPicker({
            menuKey: "game-setting",
            fallbackIcon: "landscape-line",
            label: "Setting",
            clearLabel: "Any setting",
            selectedId: setting,
            items: gameSettings,
            labels: settingLabels,
            covers: settingCovers,
            onSelect: (id) => setSetting(id as GameSetting | null),
          })}
          {renderOrientationPicker()}
          {/* The landing switch picks the money-making mode while the hero is on screen, as in OpenGame. */}
          {mode === "dock" && orientation === "portrait" && (
            <label
              className="om-sa-composer-top-pill om-game-switch"
              data-active={adBuild || undefined}
            >
              <input
                type="checkbox"
                role="switch"
                checked={playableAd}
                onChange={(event) => {
                  setPlayableAd(event.target.checked);
                  if (event.target.checked) setMultiplayer(false);
                }}
              />
              <span aria-hidden="true" />
              {t("Playable ad", undefined, "game mode")}
            </label>
          )}
          {cloudHostedGames && (
            <label
              className="om-sa-composer-top-pill om-game-switch"
              data-active={(multiplayer && !adBuild) || undefined}
            >
              <input
                type="checkbox"
                role="switch"
                checked={multiplayer && !adBuild}
                onChange={(event) => {
                  setMultiplayer(event.target.checked);
                  if (event.target.checked) setPlayableAd(false);
                }}
              />
              <span aria-hidden="true" />
              {t("Multiplayer")}
            </label>
          )}
        </div>
        <textarea
          ref={mode === "hero" ? input : dockInput}
          rows={3}
          maxLength={5000}
          value={prompt}
          placeholder={t(genrePlaceholders[genre ?? "none"])}
          aria-label={t("Describe your game")}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <div className="om-game-input-bar">
          <IconButton
            variant="ghost"
            className="om-game-send"
            aria-label={t("Start building")}
            disabled={!brief || submitting}
            onClick={() => void submit()}
            icon={<RemixIcon name={submitting ? "loader-4-line" : "arrow-up-line"} size={18} />}
          />
        </div>
      </div>
    </div>
  );
}
