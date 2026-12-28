import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { global: { headers: { Authorization: authHeader } } }
  );

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: profile } = await supabase
    .from("profiles")
    .select("is_editor")
    .eq("id", userData.user.id)
    .single();

  if (!profile?.is_editor) {
    return NextResponse.json({ error: "Editor role required" }, { status: 403 });
  }

  const { gameId, motmPlayerId, alpha } = await req.json();
  const a = clamp(Number(alpha ?? 0.25), 0.05, 0.7);

  const { data: game, error: gameErr } = await supabase
    .from("games")
    .select("*")
    .eq("id", gameId)
    .single();
  if (gameErr || !game) return NextResponse.json({ error: "Game not found" }, { status: 404 });

  const participantIds: number[] = [...game.red_player_ids, ...game.white_player_ids];

  const { data: players } = await supabase.from("players").select("*");
  if (!players) return NextResponse.json({ error: "No players" }, { status: 400 });

  await supabase.from("rating_snapshots").insert({ game_id: game.id, snapshot: players });

  const { data: votes } = await supabase
    .from("postgame_star_votes")
    .select("player_id, stars")
    .eq("game_id", game.id);

  const voteMap = new Map<number, number[]>();
  for (const v of votes ?? []) {
    const arr = voteMap.get(v.player_id) ?? [];
    arr.push(Number(v.stars));
    voteMap.set(v.player_id, arr);
  }

  for (const p of players) {
    if (!participantIds.includes(p.id)) continue;
    const arr = voteMap.get(p.id);
    if (!arr?.length) continue;

    const avgStars = arr.reduce((s, n) => s + n, 0) / arr.length;
    const match10 = avgStars * 2;
    const motmBonus = motmPlayerId === p.id ? 0.5 : 0;

    const nextAtk = clamp((1 - a) * Number(p.atk) + a * clamp(match10 + motmBonus, 1, 10), 1, 10);
    const nextDef = clamp((1 - a) * Number(p.def) + a * match10, 1, 10);
    const nextTpl = clamp((1 - a) * Number(p.tpl) + a * match10, 1, 10);
    const nextStm = clamp((1 - a) * Number(p.stm) + a * match10, 1, 10);

    await supabase
      .from("players")
      .update({
        atk: Number(nextAtk.toFixed(1)),
        def: Number(nextDef.toFixed(1)),
        tpl: Number(nextTpl.toFixed(1)),
        stm: Number(nextStm.toFixed(1)),
        updated_at: new Date().toISOString(),
      })
      .eq("id", p.id);
  }

  await supabase
    .from("games")
    .update({ motm_player_id: motmPlayerId ?? null, alpha: a, applied_postgame: true })
    .eq("id", game.id);

  return NextResponse.json({ ok: true });
}