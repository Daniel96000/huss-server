// HUSS VR game server (Colyseus 0.18)
const { Room, defineServer, defineRoom } = require("colyseus");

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

class HussRoom extends Room {
    maxClients = 16;
    maxMessagesPerSecond = 60;
    patchRate = null;
    poses = {};
    colors = {};

    messages = {
        // a player asks who else is here
        hello: (client) => {
            client.send("welcome", { id: client.sessionId, players: this.colors });
        },
        // a player reports where their head and hands are
        pose: (client, data) => {
            const p = cleanPose(data);
            if (p) this.poses[client.sessionId] = p;
        },
        "*": () => {}
    };

    onCreate() {
        // share everybody's positions about 15 times a second
        this.clock.setInterval(() => {
            if (Object.keys(this.poses).length > 0) this.broadcast("poses", this.poses);
        }, 66);
    }

    onJoin(client, options) {
        const color = cleanColor(options && options.color);
        this.colors[client.sessionId] = color;
        this.broadcast("join", { id: client.sessionId, color: color }, { except: client });
    }

    onLeave(client) {
        delete this.poses[client.sessionId];
        delete this.colors[client.sessionId];
        this.broadcast("leave", { id: client.sessionId });
    }
}

const port = parseInt(process.env.PORT, 10) || 2567;
const server = defineServer({
    rooms: {
        huss: defineRoom(HussRoom)
    }
});
server.listen(port);
