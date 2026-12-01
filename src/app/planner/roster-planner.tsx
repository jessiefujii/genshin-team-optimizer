"use client";

import { useMemo, useState } from "react";
import { belowMinimum } from "@/lib/build/minimum";
import { characterEffects } from "@/lib/scoring/effects";
import { control, quietChip } from "@/lib/ui/elements";
import ResultsList from "./results-list";
import RosterGrid from "./roster-grid";
import type { BuildCatalog, MemberGear, PlannerCharacter } from "./types";
import UidImport from "./uid-import";
import { useRoster, type Roster } from "./use-roster";
import { useTeamSearch } from "./use-team-search";
import WorthBuilding from "./worth-building";

function CharacterPicker({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        value=""
        onChange={(e) => e.target.value && onChange([...selected, e.target.value])}
        className={control}
        aria-label={label}
      >
        <option value="">{label}…</option>
        {options
          .filter((id) => !selected.includes(id))
          .map((id) => (
            <option key={id}>{id}</option>
          ))}
      </select>
      {selected.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(selected.filter((s) => s !== id))}
          className={`${quietChip} hover:line-through`}
          aria-label={`Remove ${id}`}
        >
          {id} ×
        </button>
      ))}
    </div>
  );
}

export default function RosterPlanner({
  characters,
  catalog,
}: {
  characters: PlannerCharacter[];
  catalog: BuildCatalog;
}) {
  const { roster, loaded, toggle, setEntry, setMany, importBuilds, loadSample } = useRoster();
  const [sampleStatus, setSampleStatus] = useState<"idle" | "loading" | "error">("idle");
  const [mustInclude, setMustInclude] = useState<string[]>([]);

  // The sample is a real roster's built characters (Jessie's, from eight Enka showcases), fetched on click so it stays out of the first load.
  async function onLoadSample() {
    setSampleStatus("loading");
    try {
      const full = (await import("../../../data/test-rosters/jessie.json")).default as unknown as Roster;
      // Only the built characters: 35 search in a few seconds, where all 86 took about 10 s.
      loadSample(Object.fromEntries(Object.entries(full).filter(([, e]) => e.built)));
      setSampleStatus("idle");
    } catch {
      setSampleStatus("error");
    }
  }
  const [exclude, setExclude] = useState<string[]>([]);

  const byId = useMemo(() => new Map(characters.map((c) => [c.id, c])), [characters]);
  // Builds feed the scorer's CV, ER, EM and talent checks; weapons, sets and constellations add effects.json entries.
  const owned = useMemo(
    () =>
      characters
        .filter((c) => roster[c.id])
        .map((c) => {
          const { build, constellation, built, includeAnyway } = roster[c.id];
          const effects = characterEffects(c.id, constellation, build);
          // A build below the minimum sits out of the search unless the player ticked "Include anyway" (#133).
          const below = includeAnyway ? [] : belowMinimum(build, catalog.weaponRarity, c.keyTalent);
          return { ...c, stats: build?.stats, talents: build?.talents, sets: build?.artifactSets, weaponBuild: build?.weapon, constellation, built, effects, belowMinimum: below };
        }),
    [characters, roster, catalog],
  );
  const ownedIds = owned.map((c) => c.id);
  // Each built member's weapon (#180) and artifact sets (#181), for the team detail.
  const weapons = useMemo(() => {
    const out = new Map<string, MemberGear>();
    for (const [id, e] of Object.entries(roster))
      if (e.build)
        out.set(id, {
          name: e.build.weapon.id,
          icon: catalog.weaponIcons[e.build.weapon.id],
          refinement: e.build.weapon.refinement,
          sets: e.build.artifactSets.map((s) => ({ ...s, icon: catalog.setIcons[s.set] })),
        });
    return out;
  }, [roster, catalog]);

  // Drop filters for characters that are no longer owned.
  const include = mustInclude.filter((id) => roster[id]).slice(0, 4);
  const skip = exclude.filter((id) => roster[id]);
  // Hexerei characters whose Witch's Homework quest is done, sorted so the search key is stable.
  const hexereiUnlocked = Object.keys(roster).filter((id) => roster[id].hexereiUnlocked).sort();
  const revelationUnlocked = Object.keys(roster).filter((id) => roster[id].revelationUnlocked).sort();
  // useTeamSearch keys on the option values, so a fresh object each render is fine.
  const search = useTeamSearch(owned, { mustInclude: include, exclude: skip, limit: 20, hexereiUnlocked, revelationUnlocked });

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-6">
        <UidImport roster={roster} onImport={importBuilds} />
        <RosterGrid
          characters={characters}
          catalog={catalog}
          roster={roster}
          onToggle={toggle}
          onSetEntry={setEntry}
          onSetMany={setMany}
        />
      </div>

      <section aria-labelledby="results-heading" aria-busy={search.status === "searching"}>
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="results-heading" className="text-lg font-semibold">
            Best teams
          </h2>
          <span className="text-sm text-zinc-500" aria-live="polite">
            {search.status === "searching" && "Searching…"}
            {search.status === "done" && `Top ${search.teams.length} · ${search.ms} ms`}
          </span>
        </div>

        <div className="mt-3 space-y-2">
          <CharacterPicker label="Must include" options={ownedIds} selected={include} onChange={setMustInclude} />
          <CharacterPicker label="Exclude" options={ownedIds} selected={skip} onChange={setExclude} />
        </div>

        {!loaded ? null : owned.length < 4 ? (
          <div className="mt-6 space-y-3 text-sm text-zinc-600 dark:text-zinc-400">
            <p>Pick at least 4 characters you own to see team suggestions.</p>
            {Object.keys(roster).length === 0 && (
              <p>
                <button
                  type="button"
                  onClick={onLoadSample}
                  disabled={sampleStatus === "loading"}
                  className="rounded-md bg-blue-700 px-3 py-1.5 font-medium text-white hover:bg-blue-800 disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  {sampleStatus === "loading" ? "Loading…" : "Load a sample roster"}
                </button>
                <span className="ml-2">35 built characters with real builds, to try the planner without a UID.</span>
                {sampleStatus === "error" && (
                  <span className="mt-1 block text-red-700 dark:text-red-400">Couldn&apos;t load the sample. Try again.</span>
                )}
              </p>
            )}
          </div>
        ) : search.status === "error" ? (
          <p className="mt-6 text-sm text-red-700 dark:text-red-400">{search.error}</p>
        ) : (
          <div className={search.status === "searching" ? "opacity-60" : ""}>
            <WorthBuilding suggestions={search.suggestions} byId={byId} />
            <ResultsList teams={search.teams} byId={byId} weapons={weapons} />
          </div>
        )}
      </section>
    </div>
  );
}
