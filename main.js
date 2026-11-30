// HUSS VR game server (Colyseus 0.18): players, positions and the round rules
const { Room, defineServer, defineRoom } = require("colyseus");

const COUNTDOWN = 6;    // seconds before the first trip
const TRIP_TIME = 35;   // seconds allowed for one crossing
const REST_TIME = 5;    // rest between trips
const END_TIME = 7;     // seconds the results are shown
const SAFE_Z = 60;      // the safe zones start 60 metres from the middle

// check that a list is three numbers inside sensible limits
function vec(a, lim) {
    if (!Array.isArray(a) || a.length !== 3) return null;
    const o = [];
    for (let i = 0; i < 3; i++) {
        const n = a[i];
        if (typeof n !== "number" || !isFinite(n)) return null;
        o.push(Math.max(-lim, Math.min(lim, n)));
    }
    return o;
}

function cleanPose(d) {
    if (!d || typeof d !== "object") return null;
    const p = vec(d.p, 500), f = vec(d.f, 2), l = vec(d.l, 500), r = vec(d.r, 500);
    const fl = vec(d.fl, 2), ul = vec(d.ul, 2), fr = vec(d.fr, 2), ur = vec(d.ur, 2);
    const cl = vec(d.cl, 1), cr = vec(d.cr, 1);
    if (!p || !f || !l || !r || !fl || !ul || !fr || !ur || !cl || !cr) return null;
    const s = (typeof d.s === "number" && isFinite(d.s)) ? Math.max(0.5, Math.min(4, d.s)) : 1;
    const st = (d.st === "arena" || d.st === "dead") ? d.st : "lobby";
    return { p, f, l, r, fl, ul, fr, ur, cl, cr, s, st };
}

function cleanColor(c) {
    const v = vec(c, 1);
    if (!v) return [0.3, 0.75, 0.35];
    return [Math.max(0, v[0]), Math.max(0, v[1]), Math.max(0, v[2])];
}

function newRound() {
    return { phase: "idle", timer: 0, tripIndex: 0, trips: 0, dirZ: -1, players: {} };
}

class HussRoom extends Room {
    maxClients = 16;
    maxMessagesPerSecond = 60;
    patchRate = null;
    poses = {};
    colors = {};
    round = newRound();
    syncT = 0;

    messages = {
        // a player asks who else is here and what the round is doing
        hello: (client) => {
            client.send("welcome", { id: client.sessionId, players: this.colors });
            client.send("snap", this.snap());
        },
        // a player reports where their head and hands are
        pose: (client, data) => {
            const p = cleanPose(data);
            if (p) this.poses[client.sessionId] = p;
        },
        // someone pressed START ROUND
        startRound: (client) => this.beginRound(client),
        // the monster says they hit a runner
        hit: (client, data) => this.handleHit(client, data),
        "*": () => {}
    };

    onCreate() {
        // share everybody's positions about 15 times a second
        this.clock.setInterval(() => {
            if (Object.keys(this.poses).length > 0) this.broadcast("poses", this.poses);
        }, 66);
        // run the round rules 10 times a second
        this.clock.setInterval(() => this.tick(0.1), 100);
    }

    onJoin(client, options) {
        const color = cleanColor(options && options.color);
        this.colors[client.sessionId] = color;
        this.broadcast("join", { id: client.sessionId, color: color }, { except: client });
    }

    onLeave(client) {
        const id = client.sessionId;
        delete this.poses[id];
        delete this.colors[id];
        const r = this.round;
        const pl = r.players[id];
        if (pl && r.phase !== "idle" && r.phase !== "ending") {
            if (pl.role === "monster") this.endRound("runners");
            else if (pl.alive) this.eliminate(id, "left", null);
        }
        this.broadcast("leave", { id: id });
    }

    // ---------- the round ----------
    snap() {
        const r = this.round;
        const players = {};
        for (const id in r.players) {
            players[id] = { role: r.players[id].role, alive: r.players[id].alive };
        }
        return {
            phase: r.phase,
            timer: Math.max(0, r.timer),
            tripIndex: r.tripIndex,
            trips: r.trips,
            dirZ: r.dirZ,
            players: players
        };
    }

    beginRound(client) {
        const r = this.round;
        if (r.phase !== "idle") {
            client.send("denied", { reason: "running" });
            return;
        }
        // everyone in the lobby takes part
        const ids = [];
        for (const id in this.colors) {
            const p = this.poses[id];
            if (!p || p.st !== "arena") ids.push(id);
        }
        if (ids.length < 2) {
            client.send("denied", { reason: "alone" });
            return;
        }
        const monster = ids[Math.floor(Math.random() * ids.length)];
        r.players = {};
        ids.forEach((id) => {
            r.players[id] = { role: id === monster ? "monster" : "runner", alive: true };
        });
        r.phase = "countdown";
        r.timer = COUNTDOWN;
        r.tripIndex = 0;
        r.dirZ = -1;
        r.trips = Math.min(10, Math.max(2, Math.ceil(ids.length / 2) + 1));
        this.syncT = 0;
        this.broadcast("roundStart", this.snap());
    }

    aliveRunners() {
        const out = [];
        const r = this.round;
        for (const id in r.players) {
            if (r.players[id].role === "runner" && r.players[id].alive) out.push(id);
        }
        return out;
    }

    monsterId() {
        const r = this.round;
        for (const id in r.players) {
            if (r.players[id].role === "monster") return id;
        }
        return null;
    }

    // has this runner reached the safe zone on the far side?
    inTarget(id) {
        const p = this.poses[id];
        if (!p || p.st !== "arena") return false;
        const z = p.p[2];
        return this.round.dirZ < 0 ? z <= -SAFE_Z : z >= SAFE_Z;
    }

    eliminate(id, how, by) {
        const pl = this.round.players[id];
        if (!pl || !pl.alive) return;
        pl.alive = false;
        this.broadcast("eliminated", { id: id, how: how, by: by || null });
    }

    handleHit(client, d) {
        const r = this.round;
        if (r.phase !== "running" || !d || typeof d.id !== "string") return;
        const a = r.players[client.sessionId];
        const t = r.players[d.id];
        if (!a || a.role !== "monster" || !t || t.role !== "runner" || !t.alive) return;
        const pa = this.poses[client.sessionId];
        const pt = this.poses[d.id];
        if (!pa || !pt || pa.st !== "arena" || pt.st !== "arena") return;
        if (Math.abs(pt.p[2]) >= SAFE_Z) return;   // safe zones protect runners
        const dx = pa.p[0] - pt.p[0], dy = pa.p[1] - pt.p[1], dz = pa.p[2] - pt.p[2];
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 14) return;   // too far away to be a real hit
        const how = (d.how === "rip" || d.how === "smash") ? d.how : "punch";
        this.eliminate(d.id, how, client.sessionId);
    }

    tick(dt) {
        const r = this.round;
        if (r.phase === "idle") return;
        r.timer -= dt;
        this.syncT += dt;
        if (this.syncT >= 1) {
            this.syncT = 0;
            this.broadcast("snap", this.snap());
        }
        if (r.phase === "countdown") {
            if (r.timer <= 0) this.beginTrip();
        } else if (r.phase === "running") {
            this.tickRunning();
        } else if (r.phase === "rest") {
            if (r.timer <= 0) this.beginTrip();
        } else if (r.phase === "ending") {
            if (r.timer <= 0) this.finishRound();
        }
    }

    beginTrip() {
        const r = this.round;
        r.phase = "running";
        r.timer = TRIP_TIME;
        r.dirZ = (r.tripIndex % 2 === 0) ? -1 : 1;
        this.broadcast("go", this.snap());
    }

    tickRunning() {
        const r = this.round;
        const mid = this.monsterId();
        const mp = mid ? this.poses[mid] : null;
        if (mid && mp && mp.st !== "arena") {
            this.endRound("runners");
            return;
        }
        // runners who left the arena on their own
        this.aliveRunners().forEach((id) => {
            const p = this.poses[id];
            if (p && p.st !== "arena") this.eliminate(id, "left", null);
        });
        const alive = this.aliveRunners();
        if (alive.length === 0) {
            this.endRound("monster");
            return;
        }
        let allIn = true;
        alive.forEach((id) => { if (!this.inTarget(id)) allIn = false; });
        if (allIn || r.timer <= 0) {
            if (!allIn) {
                alive.forEach((id) => { if (!this.inTarget(id)) this.eliminate(id, "time", null); });
            }
            this.finishTrip();
        }
    }

    finishTrip() {
        const r = this.round;
        r.tripIndex++;
        if (this.aliveRunners().length === 0) { this.endRound("monster"); return; }
        if (r.tripIndex >= r.trips) { this.endRound("runners"); return; }
        r.phase = "rest";
        r.timer = REST_TIME;
        this.broadcast("tripDone", this.snap());
    }

    endRound(winner) {
        const r = this.round;
        if (r.phase === "idle" || r.phase === "ending") return;
        r.phase = "ending";
        r.timer = END_TIME;
        this.broadcast("roundEnd", { winner: winner, snap: this.snap() });
    }

    finishRound() {
        this.round = newRound();
        this.broadcast("roundOver", this.snap());
    }
}

const port = parseInt(process.env.PORT, 10) || 2567;
const server = defineServer({
    rooms: {
        huss: defineRoom(HussRoom)
    }
});
server.listen(port);
