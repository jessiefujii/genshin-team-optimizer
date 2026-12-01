"use client";

import { useMemo, useState } from "react";
import { ascendedAt, levelCap } from "@/lib/build/ascension";
import { belowMinimum } from "@/lib/build/minimum";
import { ELEMENTS } from "@/types/tags";
import { control, elementChip } from "@/lib/ui/elements";
import BuildEditor from "./build-editor";
import CharacterIcon, { ArtifactIcon, WeaponIcon } from "./character-icon";
import type { BuildCatalog, PlannerCharacter } from "./types";
import type { OwnedEntry, Roster } from "./use-roster";

const WEAPONS = ["Sword", "Claymore", "Polearm", "Bow", "Catalyst"];

// An ascended level (#183): 70/80 looks like 70/70 on the card otherwise. A small up chevron after the level.
function AscendedMark({ level, ascension }: { level: number; ascension: number }) {
  const label = `Ascended: ${level}/${levelCap(ascension)}`;
  return (
    <svg viewBox="0 0 8 8" width="8" height="8" className="ml-0.5 inline-block align-super" role="img" aria-label={label}>
      <title>{label}</title>
      <path d="M1 6 L4 2 L7 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface Props {
  characters: PlannerCharacter[];
  catalog: BuildCatalog;
  roster: Roster;
  onToggle: (id: string) => void;
  onSetEntry: (id: string, entry: Partial<OwnedEntry>) => void;
  onSetMany: (ids: string[], owned: boolean) => void;
}

export default function RosterGrid({ characters, catalog, roster, onToggle, onSetEntry, onSetMany }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [element, setElement] = useState("");
  const [weapon, setWeapon] = useState("");
  const [ownedOnly, setOwnedOnly] = useState(false);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return characters.filter(
      (c) =>
        (!q || c.id.toLowerCase().includes(q)) &&
        (!element || c.element === element) &&
        (!weapon || c.weapon === weapon) &&
        (!ownedOnly || roster[c.id]),
    );
  }, [characters, search, element, weapon, ownedOnly, roster]);

  const ownedCount = Object.keys(roster).length;

  return (
    <section aria-labelledby="roster-heading">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="roster-heading" className="text-lg font-semibold">
          My roster
        </h2>
        <span className="text-sm text-zinc-500">{ownedCount} owned</span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <input
          type="search"
          placeholder="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`${control} w-full sm:w-40`}
        />
        <select value={element} onChange={(e) => setElement(e.target.value)} className={control} aria-label="Element">
          <option value="">All elements</option>
          {ELEMENTS.map((el) => (
            <option key={el}>{el}</option>
          ))}
        </select>
        <select value={weapon} onChange={(e) => setWeapon(e.target.value)} className={control} aria-label="Weapon">
          <option value="">All weapons</option>
          {WEAPONS.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={ownedOnly} onChange={(e) => setOwnedOnly(e.target.checked)} />
          Owned only
        </label>
      </div>
      <div className="mt-2 flex gap-3 text-sm">
        <button type="button" className="text-blue-700 hover:underline dark:text-blue-400" onClick={() => onSetMany(visible.map((c) => c.id), true)}>
          Own all shown ({visible.length})
        </button>
        <button type="button" className="text-blue-700 hover:underline dark:text-blue-400" onClick={() => onSetMany(visible.map((c) => c.id), false)}>
          Clear all shown
        </button>
      </div>

      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {visible.map((c) => {
          const owned = roster[c.id];
          // Their build misses the search's minimum (#133): they sit out of teams unless "Include anyway" is ticked.
          const below = owned ? belowMinimum(owned.build, catalog.weaponRarity, c.keyTalent) : [];
          return (
            <li
              key={c.id}
              className={`rounded-lg border p-2 ${
                owned
                  ? "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/40"
                  : "border-zinc-200 dark:border-zinc-800"
              }`}
            >
              <button
                type="button"
                onClick={() => onToggle(c.id)}
                aria-pressed={!!owned}
                className="flex w-full items-center gap-2 text-left"
              >
                <CharacterIcon icon={c.icon} size={40} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{c.id}</span>
                  <span className="mt-1 flex items-center gap-1 text-xs text-zinc-500">
                    <span className={elementChip(c.element)}>{c.element}</span>
                    {c.rarity}★
                  </span>
                </span>
              </button>
              {owned && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {/* Wraps on narrow cards (#468): two 2pc sets add an icon, and "Lv90 · Edit" ran past the card. */}
                  <select
                    value={owned.constellation}
                    onChange={(e) => onSetEntry(c.id, { constellation: Number(e.target.value) })}
                    className="rounded border border-zinc-300 bg-white px-1 py-0.5 dark:border-zinc-700 dark:bg-zinc-900"
                    aria-label={`${c.id} constellation`}
                  >
                    {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        C{n}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1" title="Unticked: left out of teams, listed under Worth building">
                    <input
                      type="checkbox"
                      checked={owned.built}
                      onChange={(e) => onSetEntry(c.id, { built: e.target.checked })}
                    />
                    Built
                  </label>
                  <span className="ml-auto flex items-center gap-1 whitespace-nowrap">
                    {owned.build && (
                      <WeaponIcon
                        icon={catalog.weaponIcons[owned.build.weapon.id]}
                        size={20}
                        title={`${owned.build.weapon.id} R${owned.build.weapon.refinement}`}
                      />
                    )}
                    {owned.build?.artifactSets.map((s) => (
                      <ArtifactIcon key={s.set} icon={catalog.setIcons[s.set]} size={20} title={`${s.set} ${s.pieces}pc`} />
                    ))}
                    <button
                      type="button"
                      onClick={() => setEditing(c.id)}
                      className="ml-1 text-blue-700 hover:underline dark:text-blue-400"
                      aria-label={`${owned.build ? "Edit" : "Add"} ${c.id} build`}
                    >
                      {owned.build ? (
                        <>
                          Lv{owned.build.level}
                          {ascendedAt(owned.build.level, owned.build.ascension) && <AscendedMark level={owned.build.level} ascension={owned.build.ascension!} />}
                          {" · Edit"}
                        </>
                      ) : (
                        "Add build"
                      )}
                    </button>
                  </span>
                </div>
              )}
              {below.length > 0 && (
                <label
                  className="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400"
                  title={`Left out of teams (${below.join(", ")}) unless ticked; still listed under Worth building`}
                >
                  <input
                    type="checkbox"
                    checked={!!owned.includeAnyway}
                    onChange={(e) => onSetEntry(c.id, { includeAnyway: e.target.checked })}
                  />
                  Include anyway
                </label>
              )}
              {owned && c.families?.includes("hexerei") && (
                <label
                  className="mt-1 flex items-center gap-1 text-xs"
                  title="Hexerei: Secret Rite only counts this character once their Witch's Homework quest is done"
                >
                  <input
                    type="checkbox"
                    checked={!!owned.hexereiUnlocked}
                    onChange={(e) => onSetEntry(c.id, { hexereiUnlocked: e.target.checked })}
                  />
                  Witch&apos;s Homework done
                </label>
              )}
              {owned && c.revelation && (
                <label
                  className="mt-1 flex items-center gap-1 text-xs"
                  title="Stellar Glimmer only counts this character once their Witch's Revelation quest is done"
                >
                  <input
                    type="checkbox"
                    checked={!!owned.revelationUnlocked}
                    onChange={(e) => onSetEntry(c.id, { revelationUnlocked: e.target.checked })}
                  />
                  Witch&apos;s Revelation done
                </label>
              )}
            </li>
          );
        })}
      </ul>

      {editing && roster[editing] && (
        <BuildEditor
          key={editing}
          character={characters.find((c) => c.id === editing)!}
          entry={roster[editing]}
          catalog={catalog}
          onSave={(build, quests) => {
            onSetEntry(editing, { build });
            // The quests are the account's: every Traveler keeps the same answer (#265).
            if (quests) for (const id of Object.keys(roster).filter((id) => id.startsWith("Traveler ("))) onSetEntry(id, { travelerQuests: quests });
          }}
          onClear={() => onSetEntry(editing, { build: undefined })}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
