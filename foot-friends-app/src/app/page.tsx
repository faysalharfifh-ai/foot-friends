"use client";
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { computeTopSplits, overallAvg, publicAvg, type PlayerRating } from "@/lib/balancer";

type GameRow = {
  id: number;
  title: string;
  played_on: string;
  red_player_ids: number[];
  white_player_ids: number[];
  motm_player_id: number | null;
  alpha: number;
  applied_postgame: boolean;
  winning_team?: "red" | "white" | "draw" | null;
};

type ProfileRow = {
  id: string;
  display_name: string;
  is_editor: boolean;
};

type RatingVoteRow = {
  voter_id: string;
  player_id: number;
  attacking: number;
  defending: number;
  team_play: number;
  stamina: number;
  ambiance: number;
};

type StarVoteRow = {
  game_id: number;
  voter_id: string;
  player_id: number;
  stars: number;
};

type MotmVoteRow = {
  game_id: number;
  voter_id: string;
  player_id: number;
};

type CriterionKey = "atk" | "def" | "tpl" | "amb" | "stm";
type VoteColumn = "attacking" | "defending" | "team_play" | "ambiance" | "stamina";

const KEY_TO_COL: Record<CriterionKey, VoteColumn> = {
  atk: "attacking",
  def: "defending",
  tpl: "team_play",
  amb: "ambiance",
  stm: "stamina",
};

const CRITERIA: Array<{ key: CriterionKey; label: string; secret?: boolean }> = [
  { key: "atk", label: "Attacking" },
  { key: "def", label: "Defending" },
  { key: "tpl", label: "Team Play" },
  { key: "amb", label: "Ambiance", secret: true },
  { key: "stm", label: "Stamina" },
];

function PlayerAvatar({ name, isGk }: { name: string; isGk?: boolean }) {
  const initials = name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
        isGk
          ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50"
          : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
      }`}
    >
      {initials}
    </div>
  );
}

export default function HomePage() {
  const supabase = useMemo(() => createClient(), []);
  const [email, setEmail] = useState("");
  const [authMsg, setAuthMsg] = useState("");
  const [userId, setUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [tab, setTab] = useState<"match" | "rate" | "postgame" | "history" | "squad">("match");
  const [players, setPlayers] = useState<PlayerRating[]>([]);
  const [games, setGames] = useState<GameRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Split state
  const [splits, setSplits] = useState<ReturnType<typeof computeTopSplits>>([]);
  const [splitIdx, setSplitIdx] = useState(0);
  const [matchTitle, setMatchTitle] = useState("Foot Friends Match");
  const [redIds, setRedIds] = useState<number[]>([]);
  const [whiteIds, setWhiteIds] = useState<number[]>([]);
  const [manualEdit, setManualEdit] = useState(false);

  // Post-game & community voting state
  const [selectedGameId, setSelectedGameId] = useState<number | "">("");
  const [alpha, setAlpha] = useState(0.25);
  const [motmId, setMotmId] = useState<number | "">("");
  const [starVotes, setStarVotes] = useState<Record<number, number>>({});
  const [ratingVotes, setRatingVotes] = useState<RatingVoteRow[]>([]);
  const [starVotesAll, setStarVotesAll] = useState<StarVoteRow[]>([]);
  const [motmVotesAll, setMotmVotesAll] = useState<MotmVoteRow[]>([]);

  // Squad add
  const [newName, setNewName] = useState("");
  const [newGk, setNewGk] = useState(false);
  const [toast, setToast] = useState("");

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 2600);
  }

  async function setGameWinner(gameId: number, winningTeam: "red" | "white" | "draw") {
    const { error } = await supabase
      .from("games")
      .update({ winning_team: winningTeam })
      .eq("id", gameId);

    if (error) {
      showToast(`Could not save winner: ${error.message}`);
      return;
    }
    setGames((prev) =>
      prev.map((g) => (g.id === gameId ? { ...g, winning_team: winningTeam } : g))
    );
    showToast("Winning team saved!");
  }

  async function saveMyRatingVote(playerId: number, key: CriterionKey, value: number) {
    if (!userId) return;
    const clamped = Math.max(1, Math.min(10, Number(value)));
    const field = KEY_TO_COL[key];

    const existing = ratingVotes.find(
      (v) => v.voter_id === userId && v.player_id === playerId
    );
    const pFallback = players.find((p) => p.id === playerId);

    const row: RatingVoteRow = {
      voter_id: userId,
      player_id: playerId,
      attacking: existing?.attacking ?? Number(pFallback?.atk ?? 5),
      defending: existing?.defending ?? Number(pFallback?.def ?? 5),
      team_play: existing?.team_play ?? Number(pFallback?.tpl ?? 5),
      stamina: existing?.stamina ?? Number(pFallback?.stm ?? 5),
      ambiance: existing?.ambiance ?? Number(pFallback?.amb ?? 5),
      [field]: clamped,
    };

    // Mise à jour immédiate de l'UI
    setRatingVotes((prev) => {
      const idx = prev.findIndex(
        (v) => v.voter_id === userId && v.player_id === playerId
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = row;
        return copy;
      }
      return [...prev, row];
    });

    const { error } = await supabase
      .from("player_rating_votes")
      .upsert(row, { onConflict: "voter_id,player_id" });

    if (error) {
      showToast(`Could not save rating: ${error.message}`);
      return;
    }
    showToast("Rating saved!");
  }

  async function saveMyPostGameStar(gameId: number, playerId: number, stars: number) {
    if (!userId) return;
    const row: StarVoteRow = { game_id: gameId, voter_id: userId, player_id: playerId, stars };

    setStarVotes((prev) => ({ ...prev, [playerId]: stars }));
    setStarVotesAll((prev) => {
      const idx = prev.findIndex(
        (v) => v.game_id === gameId && v.voter_id === userId && v.player_id === playerId
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = row;
        return copy;
      }
      return [...prev, row];
    });

    const { error } = await supabase
      .from("postgame_star_votes")
      .upsert(row, { onConflict: "game_id,voter_id,player_id" });

    if (error) {
      showToast(`Could not save star: ${error.message}`);
    }
  }

  async function saveMyMotmVote(gameId: number, playerId: number) {
    if (!userId) return;
    const row: MotmVoteRow = { game_id: gameId, voter_id: userId, player_id: playerId };

    setMotmId(playerId);
    setMotmVotesAll((prev) => {
      const idx = prev.findIndex((v) => v.game_id === gameId && v.voter_id === userId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = row;
        return copy;
      }
      return [...prev, row];
    });

    const { error } = await supabase
      .from("motm_votes")
      .upsert(row, { onConflict: "game_id,voter_id" });

    if (error) {
      showToast(`Could not save MOTM vote: ${error.message}`);
      return;
    }
    showToast("MOTM vote saved!");
  }

  async function loadAll(uid: string) {
    const { data: prof } = await supabase
      .from("profiles")
      .select("id, display_name, is_editor")
      .eq("id", uid)
      .maybeSingle();

    if (!prof) {
      const fallbackName = email.split("@")[0] || "Player";
      await supabase
        .from("profiles")
        .insert({ id: uid, display_name: fallbackName, is_editor: false });
      setProfile({ id: uid, display_name: fallbackName, is_editor: false });
    } else {
      setProfile(prof);
    }

    const { data: pRows } = await supabase
      .from("players")
      .select("*")
      .order("sort_order", { ascending: true });
    const list = (pRows ?? []) as PlayerRating[];
    setPlayers(list);
    setSelectedIds((prev) =>
      prev.length ? prev : list.filter((p) => !p.waitlist).slice(0, 12).map((p) => p.id)
    );

    const { data: gRows } = await supabase
      .from("games")
      .select("*")
      .order("created_at", { ascending: false });
    const gList = (gRows ?? []) as GameRow[];
    setGames(gList);

    const activeGameId = gList.length
      ? selectedGameId === ""
        ? gList[0].id
        : Number(selectedGameId)
      : null;

    if (gList.length && selectedGameId === "") {
      setSelectedGameId(gList[0].id);
      setAlpha(Number(gList[0].alpha ?? 0.25));
    }

    const [{ data: rVotes }, { data: sVotes }, { data: mVotes }] = await Promise.all([
      supabase.from("player_rating_votes").select("*"),
      supabase.from("postgame_star_votes").select("*"),
      supabase.from("motm_votes").select("*"),
    ]);

    const rList = (rVotes ?? []) as RatingVoteRow[];
    const sList = (sVotes ?? []) as StarVoteRow[];
    const mList = (mVotes ?? []) as MotmVoteRow[];

    setRatingVotes(rList);
    setStarVotesAll(sList);
    setMotmVotesAll(mList);

    if (activeGameId) {
      const myStars: Record<number, number> = {};
      for (const row of sList) {
        if (row.game_id === activeGameId && row.voter_id === uid) {
          myStars[row.player_id] = row.stars;
        }
      }
      setStarVotes(myStars);

      const myMotm = mList.find(
        (row) => row.game_id === activeGameId && row.voter_id === uid
      );
      if (myMotm) setMotmId(myMotm.player_id);
      else if (gList.length && selectedGameId === "") {
        setMotmId(gList[0].motm_player_id ?? "");
      }
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const uid = data.session?.user?.id ?? null;
      setUserId(uid);
      if (uid) loadAll(uid);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      const uid = session?.user?.id ?? null;
      setUserId(uid);
      if (uid) loadAll(uid);
      else setProfile(null);
    });
    return () => sub.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-hydrate mes étoiles et mon MOTM quand on change de match sélectionné
  useEffect(() => {
    const gid = Number(selectedGameId);
    if (!gid || !userId) return;

    const myStars: Record<number, number> = {};
    for (const row of starVotesAll) {
      if (row.game_id === gid && row.voter_id === userId) {
        myStars[row.player_id] = row.stars;
      }
    }
    setStarVotes(myStars);

    const myMotm = motmVotesAll.find(
      (row) => row.game_id === gid && row.voter_id === userId
    );
    setMotmId(myMotm ? myMotm.player_id : "");
  }, [selectedGameId, userId, starVotesAll, motmVotesAll]);

  // 1) Joueurs fusionnés avec la moyenne de TOUS les votes (Editors + Players)
  const playersWithAvg = useMemo(() => {
    return players.map((p) => {
      const votes = ratingVotes.filter((v) => v.player_id === p.id);
      if (votes.length === 0) return p;

      const n = votes.length;
      return {
        ...p,
        atk: votes.reduce((s, v) => s + Number(v.attacking), 0) / n,
        def: votes.reduce((s, v) => s + Number(v.defending), 0) / n,
        tpl: votes.reduce((s, v) => s + Number(v.team_play), 0) / n,
        stm: votes.reduce((s, v) => s + Number(v.stamina), 0) / n,
        amb: votes.reduce((s, v) => s + Number(v.ambiance), 0) / n,
      };
    });
  }, [players, ratingVotes]);

  const voteCountByPlayer = useMemo(() => {
    const counts: Record<number, number> = {};
    for (const v of ratingVotes) {
      counts[v.player_id] = (counts[v.player_id] ?? 0) + 1;
    }
    return counts;
  }, [ratingVotes]);

  // 2) Moyenne des étoiles post-game par joueur pour le match sélectionné
  const starAvgByPlayer = useMemo(() => {
    const gid = Number(selectedGameId);
    const map: Record<number, { sum: number; count: number; avg: number }> = {};
    if (!gid) return map;

    for (const row of starVotesAll) {
      if (row.game_id !== gid) continue;
      if (!map[row.player_id]) map[row.player_id] = { sum: 0, count: 0, avg: 0 };
      map[row.player_id].sum += Number(row.stars);
      map[row.player_id].count += 1;
    }
    for (const pid of Object.keys(map)) {
      const entry = map[Number(pid)];
      entry.avg = entry.sum / entry.count;
    }
    return map;
  }, [starVotesAll, selectedGameId]);

  // 3) Décompte et gagnant du MOTM pour le match sélectionné
  const motmTallies = useMemo(() => {
    const gid = Number(selectedGameId);
    const counts: Record<number, number> = {};
    if (!gid) return { counts, winnerId: null as number | null, totalVotes: 0 };

    let totalVotes = 0;
    for (const row of motmVotesAll) {
      if (row.game_id !== gid) continue;
      counts[row.player_id] = (counts[row.player_id] ?? 0) + 1;
      totalVotes += 1;
    }

    let winnerId: number | null = null;
    let bestCount = -1;
    let bestStar = -1;

    for (const [pidStr, count] of Object.entries(counts)) {
      const pid = Number(pidStr);
      const star = starAvgByPlayer[pid]?.avg ?? 0;
      if (count > bestCount || (count === bestCount && star > bestStar)) {
        bestCount = count;
        bestStar = star;
        winnerId = pid;
      }
    }

    return { counts, winnerId, totalVotes };
  }, [motmVotesAll, selectedGameId, starAvgByPlayer]);

  async function sendMagicLink(e: React.FormEvent) {
    e.preventDefault();
    setAuthMsg("");
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    setAuthMsg(error ? error.message : "Check your email for the sign-in link.");
  }

  function toggleSelect(id: number) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 12) {
        showToast("Already 12 players selected");
        return prev;
      }
      return [...prev, id];
    });
  }

  function generateBalancedSplits(nextIndex = 0) {
    const chosen = playersWithAvg.filter((p) => selectedIds.includes(p.id));
    if (chosen.length !== 12) return;
    const top = computeTopSplits(chosen, 10);
    setSplits(top);
    const idx = nextIndex % top.length;
    setSplitIdx(idx);
    setRedIds(top[idx].redIds);
    setWhiteIds(top[idx].whiteIds);
    setManualEdit(false);
  }

  function swapSide(playerId: number, from: "red" | "white") {
    if (from === "red") {
      setRedIds((r) => r.filter((x) => x !== playerId));
      setWhiteIds((w) => [...w, playerId]);
    } else {
      setWhiteIds((w) => w.filter((x) => x !== playerId));
      setRedIds((r) => [...r, playerId]);
    }
  }

  async function confirmSplit() {
    if (!profile?.is_editor) return showToast("Only Editors can confirm splits");
    if (redIds.length !== 6 || whiteIds.length !== 6) return showToast("Need 6v6 to confirm");
    const { data, error } = await supabase
      .from("games")
      .insert({
        title: matchTitle.trim() || `Foot Friends #${games.length + 1}`,
        red_player_ids: redIds,
        white_player_ids: whiteIds,
        created_by: userId,
      })
      .select()
      .single();
    if (error) return showToast(error.message);
    setGames((g) => [data as GameRow, ...g]);
    setSelectedGameId((data as GameRow).id);
    showToast("Split confirmed and saved");
  }

  async function applyPostGame() {
    if (!profile?.is_editor) return showToast("Editor role required");
    if (selectedGameId === "") return showToast("Select a game first");
    const { data: sess } = await supabase.auth.getSession();
    const token = sess.session?.access_token;
    if (!token) return;

    const winningMotm =
      motmTallies.winnerId ?? (motmId === "" ? null : Number(motmId));

    const res = await fetch("/api/postgame/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        gameId: Number(selectedGameId),
        motmPlayerId: winningMotm,
        alpha,
      }),
    });
    const out = await res.json();
    if (!res.ok) return showToast(out.error || "Failed to apply");
    showToast("Post-game ratings updated");
    if (userId) await loadAll(userId);
  }

  async function addPlayer(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.is_editor) return showToast("Editor role required");
    if (!newName.trim()) return;
    const { error } = await supabase.from("players").insert({
      name: newName.trim(),
      is_gk: newGk,
      waitlist: false,
      sort_order: players.length + 1,
    });
    if (error) return showToast(error.message);
    setNewName("");
    setNewGk(false);
    showToast("Player added");
    if (userId) await loadAll(userId);
  }

  if (!userId) {
    return (
      <main className="mx-auto max-w-md px-4 py-12 text-slate-100">
        <div className="rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h1 className="text-2xl font-bold">⚽ Foot Friends</h1>
          <p className="mt-1 text-sm text-slate-400">
            Sign in with your email magic link to vote and view teams.
          </p>
          <form onSubmit={sendMagicLink} className="mt-5 space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <button className="w-full rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950 hover:bg-emerald-400">
              Send Magic Link
            </button>
          </form>
          {authMsg && <p className="mt-3 text-sm text-emerald-300">{authMsg}</p>}
        </div>
      </main>
    );
  }

  const isEditor = Boolean(profile?.is_editor);
  const waitlist = playersWithAvg.filter((p) => !selectedIds.includes(p.id));
  const activeGame = games.find((g) => g.id === Number(selectedGameId));
  const gamePool = activeGame
    ? playersWithAvg.filter((p) =>
        [...activeGame.red_player_ids, ...activeGame.white_player_ids].includes(p.id)
      )
    : playersWithAvg.filter((p) => selectedIds.includes(p.id));

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-3">
            <img
              src="/images/logo.png"
              alt="Foot Friends"
              className="h-16 w-16 shrink-0 rounded-full object-cover ring-2 ring-emerald-400/50"
            />
            <h1 className="text-xl font-bold tracking-tight text-white">Foot Friends</h1>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {profile?.display_name} • {isEditor ? "🔓 Editor" : "👤 Player"}
          </p>
        </div>
        <button
          onClick={() => supabase.auth.signOut()}
          className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          Sign out
        </button>
      </header>

      <nav className="my-4 grid grid-cols-5 gap-1.5 rounded-xl bg-slate-900 p-1.5">
        {(["match", "rate", "postgame", "history", "squad"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg py-2 text-xs font-semibold capitalize ${
              tab === t ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-white"
            }`}
          >
            {t === "match"
              ? "1. Pick 12"
              : t === "rate"
              ? "2. Ratings"
              : t === "postgame"
              ? "3. Post-Game"
              : t === "history"
              ? "4. History"
              : "5. Squad"}
          </button>
        ))}
      </nav>

      {tab === "match" && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold">Playing 12</h2>
              <span className="rounded-md bg-slate-800 px-2.5 py-1 text-xs text-amber-300">
                {selectedIds.length} / 12
              </span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {playersWithAvg.map((p, i) => {
                const picked = selectedIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    onClick={() => toggleSelect(p.id)}
                    className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left text-sm ${
                      picked
                        ? "border-emerald-500 bg-emerald-500/10"
                        : "border-slate-800 bg-slate-950"
                    }`}
                  >
                    <span>
                      {picked ? "✅" : "⬜"} {i + 1}- <strong>{p.name}</strong>
                    </span>
                    <span className="text-xs text-slate-400">
                      ★ {publicAvg(p).toFixed(1)}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-4 flex gap-2">
              <button
                disabled={selectedIds.length !== 12}
                onClick={() => generateBalancedSplits(0)}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 disabled:opacity-40"
              >
                ⚡ Generate Red vs White
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <h2 className="mb-2 font-semibold">Liste d’attente</h2>
            {waitlist.length ? (
              <ol className="list-inside list-decimal text-sm text-slate-300">
                {waitlist.map((p) => (
                  <li key={p.id}>{p.name}</li>
                ))}
              </ol>
            ) : (
              <p className="text-xs text-slate-500">No players waiting.</p>
            )}
          </div>

          {redIds.length > 0 && (
            <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex flex-wrap gap-2">
                <input
                  value={matchTitle}
                  onChange={(e) => setMatchTitle(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                  placeholder="Match name"
                />
                <button
                  onClick={() => setManualEdit((m) => !m)}
                  className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold"
                >
                  {manualEdit ? "Done Editing" : "Edit Manually"}
                </button>
                {splits.length > 1 && (
                  <button
                    onClick={() => generateBalancedSplits(splitIdx + 1)}
                    className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold"
                  >
                    Next Split (#{((splitIdx + 1) % splits.length) + 1})
                  </button>
                )}
                <button
                  onClick={confirmSplit}
                  className="rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-slate-950"
                >
                  Confirm Split
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border-2 border-red-500/70 bg-slate-950 p-3">
                  <h3 className="mb-2 font-bold text-red-400">
                    🔴 Red Team ({redIds.length})
                  </h3>
                  {redIds.map((id) => {
                    const p = playersWithAvg.find((x) => x.id === id);
                    if (!p) return null;
                    return (
                      <div key={id} className="flex items-center justify-between py-1 text-sm">
                        <span>{p.name}</span>
                        {manualEdit && (
                          <button
                            onClick={() => swapSide(id, "red")}
                            className="rounded bg-slate-800 px-2 py-0.5 text-xs"
                          >
                            ⇄ White
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="rounded-xl border-2 border-slate-200/70 bg-slate-950 p-3">
                  <h3 className="mb-2 font-bold text-slate-100">
                    ⚪ White Team ({whiteIds.length})
                  </h3>
                  {whiteIds.map((id) => {
                    const p = playersWithAvg.find((x) => x.id === id);
                    if (!p) return null;
                    return (
                      <div key={id} className="flex items-center justify-between py-1 text-sm">
                        <span>{p.name}</span>
                        {manualEdit && (
                          <button
                            onClick={() => swapSide(id, "white")}
                            className="rounded bg-slate-800 px-2 py-0.5 text-xs"
                          >
                            ⇄ Red
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              {splits[splitIdx] && (
                <p className="text-xs text-slate-400">
                  Overall diff: {splits[splitIdx].diff.toFixed(2)} • ATK diff:{" "}
                  {splits[splitIdx].atkDiff.toFixed(2)} • DEF diff:{" "}
                  {splits[splitIdx].defDiff.toFixed(2)} • Ambiance:{" "}
                  {isEditor ? `${splits[splitIdx].ambDiff.toFixed(2)} diff` : "🔒 Editors only"}
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {tab === "rate" && (
        <section className="space-y-3">
          {playersWithAvg.map((p) => {
            const visibleCriteria = CRITERIA.filter((c) => !c.secret || isEditor);
            const myVote = ratingVotes.find(
              (v) => v.voter_id === userId && v.player_id === p.id
            );
            const nVotes = voteCountByPlayer[p.id] ?? 0;

            return (
              <div key={p.id} className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <PlayerAvatar name={p.name} isGk={p.is_gk} />
                    <div>
                      <strong>{p.name}</strong>
                      <div className="text-xs text-slate-400">
                        {nVotes} {nVotes === 1 ? "vote" : "votes"}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs text-amber-300">
                    Public avg: {publicAvg(p).toFixed(1)}{" "}
                    {isEditor ? `• All: ${overallAvg(p).toFixed(1)}` : ""}
                  </span>
                </div>
                <div className={`grid gap-2 ${isEditor ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
                  {visibleCriteria.map((c) => {
                    const col = KEY_TO_COL[c.key];
                    const myVal = myVote ? Number(myVote[col]) : Number(p[c.key] ?? 5);
                    const avgVal = Number(p[c.key] ?? 5);

                    return (
                      <div
                        key={c.key}
                        className="rounded-lg border border-slate-800 bg-slate-950 p-2"
                      >
                        <div className="flex justify-between text-xs text-slate-400">
                          <span>{c.label}</span>
                          <span title="Moyenne de tous les votes">
                            Avg {avgVal.toFixed(1)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1">
                          <input
                            type="range"
                            min={1}
                            max={10}
                            step={0.5}
                            value={myVal}
                            onChange={(e) =>
                              saveMyRatingVote(p.id, c.key, Number(e.target.value))
                            }
                            className="w-full"
                          />
                          <input
                            type="number"
                            min={1}
                            max={10}
                            step={0.1}
                            value={myVal.toFixed(1)}
                            onChange={(e) =>
                              saveMyRatingVote(p.id, c.key, Number(e.target.value))
                            }
                            className="w-14 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-center text-xs"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {tab === "postgame" &&
        (() => {
          const selectedGame = games.find((g) => g.id === Number(selectedGameId));
          const motmLeader = motmTallies.winnerId
            ? playersWithAvg.find((p) => p.id === motmTallies.winnerId)
            : null;

          return (
            <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex flex-wrap gap-2">
                <select
                  value={selectedGameId}
                  onChange={(e) =>
                    setSelectedGameId(e.target.value ? Number(e.target.value) : "")
                  }
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="">Select a confirmed game...</option>
                  {games.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} ({g.played_on})
                      {g.winning_team
                        ? ` • ${
                            g.winning_team === "red"
                              ? "Red won"
                              : g.winning_team === "white"
                              ? "White won"
                              : "Draw"
                          }`
                        : ""}
                    </option>
                  ))}
                </select>
                <select
                  value={motmId}
                  onChange={(e) => {
                    const val = e.target.value ? Number(e.target.value) : "";
                    setMotmId(val);
                    if (val && selectedGameId) {
                      saveMyMotmVote(Number(selectedGameId), val);
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="">🏆 Your MOTM vote...</option>
                  {gamePool.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({motmTallies.counts[p.id] ?? 0} votes)
                    </option>
                  ))}
                </select>
              </div>

              {motmLeader && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  🏆 Current MOTM leader: <strong>{motmLeader.name}</strong> (
                  {motmTallies.counts[motmLeader.id] ?? 0}/{motmTallies.totalVotes} votes)
                </div>
              )}

              {selectedGame && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-950 p-3 text-sm">
                  <span className="text-slate-300">Winning team:</span>
                  <div className="flex flex-wrap gap-2">
                    {(["red", "white", "draw"] as const).map((result) => {
                      const label =
                        result === "red"
                          ? "🔴 Red"
                          : result === "white"
                          ? "⚪ White"
                          : "🤝 Draw";
                      const active = selectedGame.winning_team === result;
                      return (
                        <button
                          key={result}
                          type="button"
                          disabled={!isEditor || selectedGame.applied_postgame}
                          onClick={() => setGameWinner(selectedGame.id, result)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                            active
                              ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
                          } disabled:cursor-not-allowed disabled:opacity-50`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-950 p-3 text-sm">
                <label className="flex items-center gap-2">
                  <span>Coefficient α:</span>
                  <input
                    type="number"
                    min={0.05}
                    max={0.7}
                    step={0.05}
                    value={alpha}
                    onChange={(e) => setAlpha(Number(e.target.value))}
                    className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1"
                  />
                </label>
                {isEditor && (
                  <button
                    onClick={applyPostGame}
                    className="rounded-lg bg-emerald-500 px-4 py-2 font-bold text-slate-950"
                  >
                    Apply Game Ratings
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {gamePool.map((p) => {
                  const current = starVotes[p.id] ?? 3;
                  const avg = starAvgByPlayer[p.id];
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-950 p-3"
                    >
                      <div className="flex items-center gap-2.5">
                        <PlayerAvatar name={p.name} isGk={p.is_gk} />
                        <div>
                          <span className="font-semibold">
                            {p.name} {motmTallies.winnerId === p.id ? "🏆" : ""}
                          </span>
                          <div className="text-xs text-slate-400">
                            {avg
                              ? `Avg: ${avg.avg.toFixed(1)}★ (${avg.count} votes)`
                              : "No votes yet"}
                          </div>
                        </div>
                      </div>
                      <div className="flex gap-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            onClick={() => {
                              if (selectedGameId) {
                                saveMyPostGameStar(Number(selectedGameId), p.id, n);
                              }
                            }}
                            className={`rounded-lg px-2.5 py-1 text-sm ${
                              n <= current
                                ? "border border-amber-400 bg-amber-400/20 text-amber-300"
                                : "bg-slate-900 text-slate-500"
                            }`}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })()}

{tab === "history" && (
        <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Game History</h2>
            <span className="rounded-md bg-slate-800 px-2.5 py-1 text-xs text-slate-300">
              {games.length} {games.length === 1 ? "game" : "games"}
            </span>
          </div>

          {games.length === 0 ? (
            <p className="text-sm text-slate-400">No games recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {games.map((g) => {
                // Compute MOTM: use finalized motm_player_id, else fall back to community vote leader
                let motmPlayerId = g.motm_player_id;
                let isLiveLeader = false;

                if (!motmPlayerId) {
                  const counts: Record<number, number> = {};
                  for (const row of motmVotesAll) {
                    if (row.game_id === g.id) {
                      counts[row.player_id] = (counts[row.player_id] ?? 0) + 1;
                    }
                  }
                  let bestId: number | null = null;
                  let bestCount = 0;
                  for (const [pid, count] of Object.entries(counts)) {
                    if (count > bestCount) {
                      bestCount = count;
                      bestId = Number(pid);
                    }
                  }
                  if (bestId) {
                    motmPlayerId = bestId;
                    isLiveLeader = true;
                  }
                }

                const motmPlayer = motmPlayerId
                  ? players.find((p) => p.id === motmPlayerId)
                  : null;

                const resultLabel =
                  g.winning_team === "red"
                    ? "🔴 Red Won"
                    : g.winning_team === "white"
                    ? "⚪ White Won"
                    : g.winning_team === "draw"
                    ? "🤝 Draw"
                    : "⏳ Pending";

                const resultStyle =
                  g.winning_team === "red"
                    ? "border-red-500/40 bg-red-500/15 text-red-200"
                    : g.winning_team === "white"
                    ? "border-slate-300/40 bg-slate-200/15 text-slate-100"
                    : g.winning_team === "draw"
                    ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                    : "border-slate-700 bg-slate-900 text-slate-400";

                return (
                  <div
                    key={g.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-3.5"
                  >
                    <div>
                      <div className="font-semibold text-white">{g.title}</div>
                      <div className="text-xs text-slate-400">{g.played_on}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className={`rounded-lg border px-2.5 py-1 font-semibold ${resultStyle}`}>
                        {resultLabel}
                      </span>

                      <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-semibold text-amber-200">
                        🏆{" "}
                        {motmPlayer
                          ? `${motmPlayer.name}${isLiveLeader ? " (leading)" : ""}`
                          : "No MOTM yet"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === "squad" && (
        <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
          {isEditor && (
            <form onSubmit={addPlayer} className="flex gap-2">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Add player name"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
              <label className="flex items-center gap-1 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={newGk}
                  onChange={(e) => setNewGk(e.target.checked)}
                />{" "}
                GK
              </label>
              <button className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
                Add
              </button>
            </form>
          )}
          {playersWithAvg.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between rounded-xl bg-slate-950 px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-2.5">
                <PlayerAvatar name={p.name} isGk={p.is_gk} />
                <span>
                  {p.name} {p.is_gk ? "(GK)" : ""}
                </span>
              </div>
              <span className="text-slate-400">{p.waitlist ? "Waitlist" : "Squad"}</span>
            </div>
          ))}
        </section>
      )}

      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 shadow-lg">
          {toast}
        </div>
      )}
    </main>
  );
}