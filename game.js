(() => {
	const W = 1000, H = 650;
	const LEG_X = 14, LEG_Y = 16, BODY_HALF = 10, BODY_BOTTOM = 8;
	const THRUST = 95, TURN = 2.2, SPIN_ACC = 2.0;
	const MAX_DESCENT = 40, MAX_DRIFT = 25, MAX_TILT_DEG = 20;
	const WALL_HALF = 3;
	const FARE_COLORS = { A: '#ff6b6b', B: '#4fc3f7', C: '#ffd54f' };
	const ROD = 85, TIP_MASS = 0.25, LOAD_MASS = 0.75, MAG_R = 24, MAG_F = 100, LOAD_R = 10, STEP = 1 / 240, ROD_ITER = 8;

	const canvas = document.getElementById('game');
	const ctx = canvas.getContext('2d');
	const touchBar = document.getElementById('touch');
	const keys = { left: false, right: false, thrust: false };
	const KEYMAP = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'thrust', KeyW: 'thrust', Space: 'thrust' };
	const makeLevel = window.LunarLevels.makeLevel;
	// Testing aid: ?above starts the cargo level hovering directly over the load.
	const TEST_ABOVE = new URLSearchParams(location.search).has('above');
	if (TEST_ABOVE) window.__state = () => state;

	// Camera: zoom in when the craft gets low over the ground, back out when it climbs away.
	const ZOOM = 2.2, ZOOM_IN_ALT = 90, ZOOM_OUT_ALT = 170, CAM_RATE = 4;
	let moverT = 0;
	let cam = { z: 1, x: W / 2, y: H / 2, close: false };
	let scale = 1, level = 1, score = 0, state, terrain, particles = [], typed = '';
	const stars = Array.from({ length: 160 }, () => ({ x: rand(0, W), y: rand(0, H * 0.75), r: rand(0.5, 1.8), b: rand(0.3, 1) }));

	function rand(a, b) { return a + Math.random() * (b - a); }
	function wrap(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
	function clamp01(v) { return Math.min(1, Math.max(0, v)); }
	function inside(p, o) { return p.x >= o.x && p.x <= o.x + o.w && p.y >= o.y && p.y <= o.y + o.h; }
	function inPoly(p, poly) {
		let c = false;
		for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
			const [xi, yi] = poly[i], [xj, yj] = poly[j];
			if ((yi > p.y) !== (yj > p.y) && p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi) c = !c;
		}
		return c;
	}
	function hitsObstacle(p, o) { return inside(p, o) && (!o.poly || inPoly(p, o.poly)); }
	function boxTouches(p, r, o) { return p.x + r >= o.x && p.x - r <= o.x + o.w && p.y + r >= o.y && p.y - r <= o.y + o.h; }

	// Landing limits for this level: terrain.limits overrides any of descent, drift and tilt (degrees).
	function limits() {
		const l = terrain.limits || {}, tiltDeg = l.tilt ?? MAX_TILT_DEG;
		return { descent: l.descent ?? MAX_DESCENT, drift: l.drift ?? MAX_DRIFT, tilt: tiltDeg * Math.PI / 180, tiltDeg };
	}

	function groundY(x) {
		const t = Math.min(W, Math.max(0, x)) / terrain.step;
		const i = Math.min(Math.floor(t), terrain.pts.length - 2);
		const f = t - i;
		return terrain.pts[i] * (1 - f) + terrain.pts[i + 1] * f;
	}

	function newAttempt() {
		terrain = makeLevel(level);
		const r = terrain.rnd;
		state = {
			status: 'playing', x: 120 + r() * (W - 240), y: 80,
			vx: -25 + r() * 50, vy: 0, a: -0.2 + r() * 0.4,
			gravity: Math.min(60, 40 + level * 2),
			thrusting: false, reason: '', gain: 0, base: 0, rating: '', parts: null,
		};
		if (terrain.start) Object.assign(state, terrain.start);
		if (terrain.gravity !== undefined) state.gravity = terrain.gravity;
		// Taxi: each fare is waiting, riding or dropped; only one rides at a time.
		if (terrain.spots) Object.assign(state, { fares: { A: 'waiting', B: 'waiting', C: 'waiting' }, riding: null, dropped: 0, time: 0 });
		moverT = 0;
		if (terrain.gates) Object.assign(state, { gravity: 0, spin: terrain.startSpin, gate: 0, inTube: -1, warn: null });
		if (terrain.restAt !== undefined) {
			// Sit the craft on the slope: tilt to match the ground under the feet and put both feet on it.
			const X = terrain.restAt, gl = groundY(X - LEG_X), gr = groundY(X + LEG_X), a = Math.atan2(gr - gl, 2 * LEG_X);
			Object.assign(state, { x: X + LEG_Y * Math.sin(a), y: (gl + gr) / 2 - LEG_Y * Math.cos(a), vx: 0, a, resting: true });
			state.rest = { x: state.x, y: state.y, a };
		}
		particles = [];
		cam = { z: 1, x: W / 2, y: H / 2, close: false };
		if (terrain.orbit) Object.assign(state, terrain.orbit.start, { gravity: 0, t: 0, acc: 0 });
		if (terrain.tow) {
			const T = terrain.tow, { start: c, payload: p } = T;
			Object.assign(state, { x: c.x, y: c.y, vx: 0, vy: 0, a: c.a, gravity: T.gravity ?? 0, acc: 0, still: 0, parked: !!T.parked });
			state.cp = { x: c.x, y: c.y, ox: c.x, oy: c.y, w: 1 };
			state.pl = { x: p.x, y: p.y, ox: p.x, oy: p.y, w: 1 / T.payloadMass };
		}
		if (terrain.transport) {
			const T = terrain.transport;
			const homes = T.loads.map(p => ({ x: p.x, y: p.y ?? groundY(p.x) - LOAD_R }));
			if (T.gravity !== undefined) state.gravity = T.gravity;
			if (T.start) Object.assign(state, { x: T.start.x, y: T.start.y, vx: 0, a: 0 });
			if (TEST_ABOVE) Object.assign(state, { x: homes[0].x, y: homes[0].y - ROD - 60, vx: 0, a: 0 });
			state.cp = { x: state.x, y: state.y, ox: state.x - state.vx / 240, oy: state.y, w: 1 };
			state.tip = { x: state.x, y: state.y + ROD, ox: state.x, oy: state.y + ROD, w: 1 / TIP_MASS };
			state.loads = homes.map(({ x, y }) => ({ x, y, ox: x, oy: y, hx: x, hy: y, w: 1 / LOAD_MASS, done: false, flying: false }));
			state.hook = -1;
			state.delivered = 0;
			state.acc = 0;
		}
	}

	function newGame() {
		level = 1;
		score = 0;
		newAttempt();
		state.status = 'ready';
	}

	function action() {
		if (state.status === 'playing') return;
		if (state.status === 'ready') { state.status = 'playing'; return; }
		if (state.status === 'landed' || state.status === 'delivered' || state.status === 'complete') level++;
		newAttempt();
	}

	function jumpTo(n) {
		if (!(n >= 1)) return;
		level = n;
		newAttempt();
		state.status = 'ready';
	}

	function verlet(p, ax, ay, h) {
		const vx = p.x - p.ox, vy = p.y - p.oy;
		p.ox = p.x;
		p.oy = p.y;
		p.x += vx + ax * h * h;
		p.y += vy + ay * h * h;
	}

	function solveRod(a, b) {
		const dx = b.x - a.x, dy = b.y - a.y;
		const d = Math.hypot(dx, dy) || 1e-6;
		// Tension only: a rigid pole would prop the craft up and topple it around the load.
		if (d <= ROD) return;
		const k = (d - ROD) / d;
		const sum = a.w + b.w;
		a.x += dx * k * (a.w / sum);
		a.y += dy * k * (a.w / sum);
		b.x -= dx * k * (b.w / sum);
		b.y -= dy * k * (b.w / sum);
	}

	function stayOnGround(p, r) {
		if (p.x < r || p.x > W - r) {
			p.x = Math.min(W - r, Math.max(r, p.x));
			p.ox = p.x;
		}
		const g = groundY(p.x) - r;
		if (p.y > g) {
			p.y = g;
			p.oy = g;
			p.ox = p.x - (p.x - p.ox) * 0.97;
		}
	}

	function updateTransport(dt) {
		if (dt <= 0) return;
		const s = state, T = terrain.transport, { cp } = s;
		if (keys.left) s.a -= TURN * dt;
		if (keys.right) s.a += TURN * dt;
		s.a = wrap(s.a);

		s.thrusting = keys.thrust;
		let tax = 0, tay = 0;
		if (s.thrusting) {
			tax = THRUST * T.thrustMul * Math.sin(s.a);
			tay = -THRUST * T.thrustMul * Math.cos(s.a);
			emitExhaust();
		}

		// Verlet needs a constant step: a varying frame dt changes the implied velocity every frame.
		s.acc += dt;
		while (s.acc >= STEP) {
			s.acc -= STEP;
			stepTransport(tax, tay);
		}

		s.x = cp.x;
		s.y = cp.y;
		s.vx = (cp.x - cp.ox) / STEP;
		s.vy = (cp.y - cp.oy) / STEP;
		checkContact();
		if (s.status === 'playing' && s.hook >= 0 && boxTouches(s.loads[s.hook], LOAD_R, T.zone)) release();
		if (!T.target) for (const l of s.loads) if (s.status === 'playing' && (l.settling || l.done)) checkSettle(l, dt);
	}

	// Cargo levels: a released load counts once it rests inside the zone, and goes home if it ever leaves.
	function checkSettle(l, dt) {
		const z = terrain.transport.zone;
		if (!boxTouches(l, LOAD_R, z)) return respawn(l);
		if (l.done) return;
		const still = Math.hypot(l.x - l.ox, l.y - l.oy) / STEP < 3;
		l.still = still ? l.still + dt : 0;
		if (l.still >= 0.5 && inside(l, z)) {
			l.settling = false;
			l.done = true;
			if (score1(l)) deliver();
		}
	}

	function stepTransport(tax, tay) {
		const s = state, { cp, tip, loads } = s, h = STEP, hooked = loads[s.hook];
		let target = null, mx = 0, my = 0;
		if (!hooked) {
			// Magnet: equal and opposite pull on the nearest waiting load, so it is drawn in rather than snapped onto the pole.
			let best = MAG_R;
			for (const l of loads) {
				const d = Math.hypot(l.x - tip.x, l.y - tip.y);
				if (!l.done && !l.flying && !l.settling && d < best) { best = d; target = l; }
			}
			if (target) {
				const d = best || 1e-6, f = MAG_F * (1 - d / MAG_R) + MAG_F * 0.5;
				mx = (target.x - tip.x) / d * f;
				my = (target.y - tip.y) / d * f;
			}
		}
		verlet(cp, tax, tay + s.gravity, h);
		if (!hooked) verlet(tip, mx * tip.w, s.gravity + my * tip.w, h);
		for (const l of loads) {
			const pull = l === target ? l.w : 0;
			verlet(l, -mx * pull, s.gravity - my * pull, h);
			if (l.flying) checkFlight(l);
			else if (terrain.transport.target && !l.done && l !== hooked) checkLoose(l);
		}
		const end = hooked || tip;
		for (let it = 0; it < ROD_ITER; it++) {
			solveRod(cp, end);
			if (!hooked) stayOnGround(tip, 1);
			separateLoads(loads);
			for (const l of loads) stayOnGround(l, LOAD_R);
		}
		if (target && Math.hypot(tip.x - target.x, tip.y - target.y) < 3) attach(loads.indexOf(target));

		if (cp.y < 20) { cp.y = 20; cp.oy = 20; }
		if (terrain.transport.noGround && cp.y > H - 20) { cp.y = H - 20; cp.oy = cp.y; }
		if (cp.x < 0 || cp.x > W) { cp.x = Math.min(W, Math.max(0, cp.x)); cp.ox = cp.x; }
	}

	function separateLoads(loads) {
		// Push overlapping crates apart along the shallower axis, split by mass, so they can stack.
		for (let i = 0; i < loads.length; i++) {
			for (let j = i + 1; j < loads.length; j++) {
				const a = loads[i], b = loads[j], dx = b.x - a.x, dy = b.y - a.y;
				if (a.gone || b.gone) continue;
				const px = 2 * LOAD_R - Math.abs(dx), py = 2 * LOAD_R - Math.abs(dy);
				if (px <= 0 || py <= 0) continue;
				const ka = a.w / (a.w + b.w), kb = b.w / (a.w + b.w);
				if (px < py) {
					const sx = Math.sign(dx) || 1;
					a.x -= sx * px * ka;
					b.x += sx * px * kb;
				} else {
					const sy = Math.sign(dy) || 1;
					a.y -= sy * py * ka;
					b.y += sy * py * kb;
					a.ox = a.x - (a.x - a.ox) * 0.97;
					b.ox = b.x - (b.x - b.ox) * 0.97;
				}
			}
		}
	}

	function attach(i) {
		// Merge tip and load into one body, conserving momentum, so the pole end never jumps.
		const { tip } = state, load = state.loads[i], mt = 1 / tip.w, ml = 1 / load.w, m = mt + ml;
		// Sit the merged body exactly at the tip: any overshoot past ROD would be snapped back as a huge velocity.
		const vx = ((tip.x - tip.ox) * mt + (load.x - load.ox) * ml) / m;
		const vy = ((tip.y - tip.oy) * mt + (load.y - load.oy) * ml) / m;
		load.x = tip.x;
		load.y = tip.y;
		load.ox = tip.x - vx;
		load.oy = tip.y - vy;
		load.w = 1 / m;
		state.hook = i;
	}

	function checkFlight(l) {
		if (boxTouches(l, LOAD_R, terrain.transport.target)) {
			// Hit: the load is absorbed by the target so it can't block later shots.
			l.flying = false;
			l.done = l.gone = true;
			if (score1(l)) deliver();
		} else if (atEdge(l)) {
			respawn(l);
		}
	}

	// A loose load knocked off screen or into the release strip would be lost, so send it home.
	function checkLoose(l) {
		if (atEdge(l) || boxTouches(l, LOAD_R, terrain.transport.zone)) respawn(l);
	}

	function atEdge(l) {
		return l.x < LOAD_R || l.x > W - LOAD_R || l.y < LOAD_R || l.y > groundY(l.x) - LOAD_R;
	}

	function respawn(l) {
		// Puff where it struck and put it back where it started.
		for (let i = 0; i < 16; i++) {
			const life = rand(0.3, 0.6);
			particles.push({ x: l.x, y: l.y, vx: rand(-90, 90), vy: rand(-90, 90), life, max: life, color: '#9aa3b5', size: 2 });
		}
		if (l.done && !l.gone) state.delivered--;
		l.flying = l.settling = l.done = false;
		l.x = l.ox = l.hx;
		l.y = l.oy = l.hy;
	}

	// Count one delivered load and celebrate it; true once every load is in.
	function score1(load) {
		const s = state;
		s.delivered++;
		for (let i = 0; i < 40; i++) {
			const life = rand(0.6, 1.2);
			particles.push({ x: load.x, y: load.y, vx: rand(-140, 140), vy: rand(-180, -30), life, max: life, color: i % 2 ? '#3ddc84' : '#ffc247', size: rand(2, 3.5) });
		}
		return s.delivered === s.loads.length;
	}

	function release() {
		const s = state, load = s.loads[s.hook], tip = s.tip;
		if (terrain.transport.target) load.flying = true;
		else Object.assign(load, { settling: true, still: 0 });
		// Split the merged body: tip and load both keep its position and velocity, so the load falls on with its momentum.
		tip.x = load.x;
		tip.y = load.y;
		tip.ox = load.ox;
		tip.oy = load.oy;
		load.w = 1 / LOAD_MASS;
		s.hook = -1;
	}

	function moonAt(t) {
		const { earth: e, moon: m } = terrain.orbit, th = m.phase + m.w * t;
		return { x: e.x + m.R * Math.cos(th), y: e.y + m.R * Math.sin(th), vx: -m.R * m.w * Math.sin(th), vy: m.R * m.w * Math.cos(th) };
	}

	// Pull from the Earth and the Moon (at time t) on a point.
	function orbitGravity(x, y, t) {
		const { earth: e, moon: m } = terrain.orbit, mp = moonAt(t);
		let ax = 0, ay = 0;
		for (const [bx, by, gm] of [[e.x, e.y, e.gm], [mp.x, mp.y, m.gm]]) {
			const dx = bx - x, dy = by - y, r2 = dx * dx + dy * dy, r = Math.sqrt(r2);
			ax += gm * dx / (r2 * r);
			ay += gm * dy / (r2 * r);
		}
		return [ax, ay];
	}

	// Semi-implicit Euler (velocity first, then position) keeps orbits from slowly spiralling in or out.
	function updateOrbit(dt) {
		const s = state, O = terrain.orbit, { earth: e, moon: m } = O;
		if (keys.left) s.a -= TURN * dt;
		if (keys.right) s.a += TURN * dt;
		s.a = wrap(s.a);
		s.thrusting = keys.thrust;
		const f = s.thrusting ? THRUST * O.thrustMul : 0, tx = f * Math.sin(s.a), ty = -f * Math.cos(s.a);
		if (s.thrusting) emitExhaust();
		s.acc += dt;
		while (s.acc >= STEP) {
			s.acc -= STEP;
			const [gx, gy] = orbitGravity(s.x, s.y, s.t);
			s.vx += (gx + tx) * STEP;
			s.vy += (gy + ty) * STEP;
			s.x += s.vx * STEP;
			s.y += s.vy * STEP;
			s.t += STEP;
		}
		const hull = hullSegments(s).flatMap(q => [[q.x1, q.y1], [q.x2, q.y2]]);
		const reach = (bx, by, r) => hull.some(([x, y]) => Math.hypot(x - bx, y - by) <= r);
		if (reach(e.x, e.y, e.r + e.atmo)) return crash('Burned up in the atmosphere');
		const mp = moonAt(s.t);
		if (reach(mp.x, mp.y, m.r)) {
			// Measure the touchdown against the Moon's surface: descent along its radius, drift across it, tilt from its upright.
			const nx = (s.x - mp.x) / Math.hypot(s.x - mp.x, s.y - mp.y), ny = (s.y - mp.y) / Math.hypot(s.x - mp.x, s.y - mp.y);
			const rvx = s.vx - mp.vx, rvy = s.vy - mp.vy, descent = -(rvx * nx + rvy * ny), drift = rvx * -ny + rvy * nx;
			const tilt = wrap(s.a - Math.atan2(nx, -ny)), lim = limits();
			if (descent > lim.descent) return crash('Hit the Moon too hard');
			if (Math.abs(drift) > lim.drift) return crash('Skidded across the Moon');
			if (Math.abs(tilt) > lim.tilt) return crash('Landed on the Moon at too steep an angle');
			Object.assign(s, { vx: mp.vx, vy: mp.vy });
			return touchdown({ vy: descent, vx: drift, a: tilt, centre: 1 });
		}
		if (Math.hypot(s.x - e.x, s.y - e.y) > 700) return crash('Drifted off into deep space');
	}

	// Coast forward with no thrust to show where the craft is heading, and where the Moon will be at the closest pass.
	function predictOrbit() {
		const s = state, { earth: e, moon: m } = terrain.orbit, h = 1 / 60, pts = [];
		let x = s.x, y = s.y, vx = s.vx, vy = s.vy, t = s.t, best = { d: Infinity };
		for (let i = 0; i < 20 * 60; i++) {
			const [gx, gy] = orbitGravity(x, y, t);
			vx += gx * h;
			vy += gy * h;
			x += vx * h;
			y += vy * h;
			t += h;
			pts.push([x, y]);
			const mp = moonAt(t), d = Math.hypot(x - mp.x, y - mp.y);
			if (d < best.d) best = { d, x, y, mx: mp.x, my: mp.y };
			if (Math.hypot(x - e.x, y - e.y) < e.r + e.atmo || d < m.r) break;
		}
		return { pts, best };
	}

	// A rigid pole: push or pull both ends back to exactly its length, split by inverse mass so momentum is kept.
	function solvePole(a, b, len) {
		const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-6;
		const k = (d - len) / d / (a.w + b.w);
		a.x += dx * k * a.w;
		a.y += dy * k * a.w;
		b.x -= dx * k * b.w;
		b.y -= dy * k * b.w;
	}

	// The craft and the payload are two masses on a stiff pole in zero gravity. Thrust only acts on the craft,
	// so thrust across the pole sets the pair spinning about their shared centre of mass, which sits near the payload.
	function updateTow(dt) {
		if (dt <= 0) return;
		const s = state, T = terrain.tow, { cp, pl } = s;
		// Parked: hold everything still until the first thrust.
		if (s.parked) {
			s.thrusting = false;
			if (!keys.thrust) return;
			s.parked = false;
		}
		if (keys.left) s.a -= TURN * dt;
		if (keys.right) s.a += TURN * dt;
		s.a = wrap(s.a);
		s.thrusting = keys.thrust;
		const f = s.thrusting ? THRUST * T.thrustMul : 0, ax = f * Math.sin(s.a), ay = -f * Math.cos(s.a);
		if (s.thrusting) emitExhaust();
		s.acc += dt;
		const g = s.gravity, h = T.payload.half;
		while (s.acc >= STEP) {
			s.acc -= STEP;
			verlet(cp, ax, ay + g, STEP);
			verlet(pl, 0, g, STEP);
			solvePole(cp, pl, T.pole);
			if (T.ground) {
				// The payload can sit on and slide along the ground, but a hard drop smashes it.
				const gy = groundY(pl.x) - h;
				if (pl.y > gy) {
					if ((pl.y - pl.oy) / STEP > T.smash) return crash('The payload hit the ground too hard');
					pl.y = pl.oy = gy;
					pl.ox = pl.x - (pl.x - pl.ox) * 0.9;
				}
			}
		}
		s.x = cp.x;
		s.y = cp.y;
		s.vx = (cp.x - cp.ox) / STEP;
		s.vy = (cp.y - cp.oy) / STEP;
		s.plSpeed = Math.hypot(pl.x - pl.ox, pl.y - pl.oy) / STEP;

		// Crash if the craft, the pole or the payload box touches any wall (or, with ground, if the craft or pole touches it).
		const seg = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
		const box = (x0, y0, x1, y1) => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
		const walls = terrain.obstacles.flatMap(o => box(o.x, o.y, o.x + o.w, o.y + o.h));
		if (hullTouches(walls)) return crash('The craft hit a wall');
		const pole = [seg(cp.x, cp.y, pl.x, pl.y)], cargo = box(pl.x - h, pl.y - h, pl.x + h, pl.y + h);
		if (partsTouch(pole, walls)) return crash('The pole hit a wall');
		if (partsTouch(cargo, walls)) return crash('The payload hit a wall');
		if (T.ground) {
			if (hullSegments(s).some(q => q.y1 >= groundY(q.x1) || q.y2 >= groundY(q.x2))) return crash('The craft hit the ground');
			for (let k = 0; k <= 8; k++) {
				const t = k / 8 * (1 - h / T.pole), x = cp.x + (pl.x - cp.x) * t, y = cp.y + (pl.y - cp.y) * t;
				if (y >= groundY(x)) return crash('The pole hit the ground');
			}
		}

		// Open box: going back out of the entrance is lost; getting the whole payload past the exit line wins.
		if (T.entrance && (cp.x < -30 || pl.x < -30)) return crash('Went back out of the entrance');
		if (T.exit) {
			if (pl.x - h > T.exit.x) deliver();
			return;
		}
		// Dock: the whole payload inside the dock, moving slower than dockSpeed, for half a second.
		const d = T.dock, inDock = pl.x - h >= d.x && pl.x + h <= d.x + d.w && pl.y - h >= d.y && pl.y + h <= d.y + d.h;
		s.still = inDock && s.plSpeed < T.dockSpeed ? s.still + dt : 0;
		if (s.still >= 0.5) deliver();
	}

	// Where a moving part is now: a windmill's blades as segments from the hub, a panel's rect, or a lane's vehicles as rects.
	function moverShape(m) {
		if (m.type === 'lane') {
			// Lay the pattern end to end along a loop long enough to run from off one side of the screen to off the other.
			const M = 150, L = m.pattern.reduce((t, v) => t + v.len + v.gap, 0), loop = L * Math.ceil((W + 2 * M) / L), out = [];
			for (let base = 0; base < loop; base += L) {
				let at = base;
				for (const v of m.pattern) {
					const x = (((at + m.speed * moverT) % loop) + loop) % loop - M;
					out.push({ x, y: m.y + 8, w: v.len, h: m.h - 16 });
					at += v.len + v.gap;
				}
			}
			return out;
		}
		if (m.type === 'windmill') {
			return Array.from({ length: m.blades }, (_, k) => {
				const a = m.phase + m.speed * moverT + k * 2 * Math.PI / m.blades;
				return { x1: m.x, y1: m.y, x2: m.x + m.len * Math.cos(a), y2: m.y + m.len * Math.sin(a) };
			});
		}
		// Panels hold shut, slide open, hold open, then slide shut again.
		const f = clamp01(0.5 + 1.5 * Math.sin(2 * Math.PI * moverT / m.period + m.phase));
		return { x: m.x + m.dx * f, y: m.y + m.dy * f, w: m.w, h: m.h };
	}

	function checkMovers() {
		const seg = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
		for (const m of terrain.movers) {
			const sh = moverShape(m);
			const edges = r => [seg(r.x, r.y, r.x + r.w, r.y), seg(r.x + r.w, r.y, r.x + r.w, r.y + r.h),
				seg(r.x + r.w, r.y + r.h, r.x, r.y + r.h), seg(r.x, r.y + r.h, r.x, r.y)];
			const parts = m.type === 'windmill' ? sh : m.type === 'lane' ? sh.flatMap(edges) : edges(sh);
			const msg = { windmill: 'Hit a windmill blade', panel: 'Hit a sliding panel', lane: 'Hit by traffic' }[m.type];
			if (hullTouches(parts)) return crash(msg);
		}
	}

	function deliver() {
		const s = state;
		s.status = 'delivered';
		s.thrusting = false;
		s.gain = 200 * level;
		score += s.gain;
	}

	function update(dt) {
		updateParticles(dt);
		const s = state;
		if (terrain.movers && s.status !== 'crashed') moverT += dt;
		if (terrain.spots && s.status === 'playing') s.time += dt;
		if (s.status !== 'playing') return;
		if (terrain.transport) return updateTransport(dt);
		if (terrain.tow) return updateTow(dt);
		if (terrain.orbit) return updateOrbit(dt);
		if (terrain.gates) return updateGates(dt);
		if (s.resting) {
			// Parked on the ground: nothing moves until the thruster lifts the craft off.
			s.thrusting = false;
			if (!keys.thrust) return;
			s.resting = false;
			s.lifting = true;
		}
		if (keys.left) s.a -= TURN * dt;
		if (keys.right) s.a += TURN * dt;
		s.a = wrap(s.a);

		s.thrusting = keys.thrust;
		let ax = 0, ay = s.gravity;
		for (const w of terrain.winds) if (inside({ x: s.x, y: s.y }, w)) ax += w.ax;
		if (s.thrusting) {
			ax += THRUST * Math.sin(s.a);
			ay -= THRUST * Math.cos(s.a);
			emitExhaust();
		}
		s.vx += ax * dt;
		s.vy += ay * dt;
		s.x += s.vx * dt;
		s.y += s.vy * dt;

		if (s.x < 0 || s.x > W) {
			s.x = Math.min(W, Math.max(0, s.x));
			s.vx = -s.vx * 0.5;
		}
		if (s.y < 20) {
			s.y = 20;
			s.vy = Math.max(0, s.vy);
		}
		checkContact();
		if (terrain.movers && s.status === 'playing') checkMovers();
		if (terrain.floaters && s.status === 'playing') checkFloaters();
	}

	function updateGates(dt) {
		const s = state, gates = terrain.gates, thrust = THRUST * (terrain.thrustMul ?? 1);
		// No stabilizers: left/right change the spin rate, and the craft keeps turning until countered.
		if (!terrain.noSteer) {
			if (keys.left) s.spin -= SPIN_ACC * dt;
			if (keys.right) s.spin += SPIN_ACC * dt;
		}
		s.a = wrap(s.a + s.spin * dt);

		s.thrusting = keys.thrust;
		if (s.thrusting) {
			s.vx += thrust * Math.sin(s.a) * dt;
			s.vy -= thrust * Math.cos(s.a) * dt;
			emitExhaust();
		}
		const px = s.x, py = s.y;
		s.x += s.vx * dt;
		s.y += s.vy * dt;
		if (s.warn && (s.warn.t -= dt) <= 0) s.warn = null;
		// Test gate crossings before wrapping, while the move is still one straight segment on screen.
		for (let i = 0; i < gates.length && s.status === 'playing'; i++) {
			const g = gates[i];
			if (!g.tube) {
				if (segmentsCross(px, py, s.x, s.y, g)) passGate(i);
				continue;
			}
			if (hullTouches(g.walls)) return crash('Touched the tube wall');
			const forward = (s.x - px) * g.dx + (s.y - py) * g.dy > 0;
			if (segmentsCross(px, py, s.x, s.y, g.entry)) {
				s.inTube = forward ? i : -1;
			} else if (segmentsCross(px, py, s.x, s.y, g.exit)) {
				if (forward && s.inTube === i) passGate(i);
				else if (!forward) {
					const m = mid(g.exit);
					s.warn = { x: m.x, y: m.y, t: 1.5 };
				}
				s.inTube = -1;
			}
		}
		s.x = (s.x % W + W) % W;
		s.y = (s.y % H + H) % H;
	}

	// The craft's outline as line segments: body box, antenna, legs and feet.
	function hullSegments(s) {
		const k = terrain.craftScale ?? 1, c = Math.cos(s.a) * k, sn = Math.sin(s.a) * k;
		const at = (lx, ly) => [s.x + lx * c - ly * sn, s.y + lx * sn + ly * c];
		const B = BODY_HALF, lines = [
			[-B, -B, B, -B], [B, -B, B, BODY_BOTTOM], [B, BODY_BOTTOM, -B, BODY_BOTTOM], [-B, BODY_BOTTOM, -B, -B],
			[0, -B, 0, -B - 8], [-8, 4, -LEG_X, LEG_Y], [8, 4, LEG_X, LEG_Y],
			[-LEG_X - 5, LEG_Y, -LEG_X + 5, LEG_Y], [LEG_X - 5, LEG_Y, LEG_X + 5, LEG_Y],
		];
		return lines.map(([a, b, d, e]) => {
			const [x1, y1] = at(a, b), [x2, y2] = at(d, e);
			return { x1, y1, x2, y2 };
		});
	}

	// True when any part of the craft's outline comes within a wall's half-thickness of one of the walls.
	function hullTouches(walls) {
		return partsTouch(hullSegments(state), walls);
	}

	function partsTouch(hull, walls) {
		return walls.some(w => hull.some(h => segmentsCross(h.x1, h.y1, h.x2, h.y2, w)
			|| Math.min(segDist(h.x1, h.y1, w), segDist(h.x2, h.y2, w), segDist(w.x1, w.y1, h), segDist(w.x2, w.y2, h)) < WALL_HALF));
	}

	function mid(g) { return { x: (g.x1 + g.x2) / 2, y: (g.y1 + g.y2) / 2 }; }

	function segDist(x, y, g) {
		const dx = g.x2 - g.x1, dy = g.y2 - g.y1;
		const t = Math.max(0, Math.min(1, ((x - g.x1) * dx + (y - g.y1) * dy) / (dx * dx + dy * dy)));
		return Math.hypot(g.x1 + t * dx - x, g.y1 + t * dy - y);
	}

	function segmentsCross(ax, ay, bx, by, g) {
		const side = (x1, y1, x2, y2, x, y) => Math.sign((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1));
		return side(g.x1, g.y1, g.x2, g.y2, ax, ay) !== side(g.x1, g.y1, g.x2, g.y2, bx, by)
			&& side(ax, ay, bx, by, g.x1, g.y1) !== side(ax, ay, bx, by, g.x2, g.y2);
	}

	// The next gate in order advances; any other gate, once one is done, undoes all progress.
	function passGate(i) {
		const s = state, g = terrain.gates[i], { x: mx, y: my } = mid(g.tube ? g.exit : g);
		const good = i === s.gate;
		if (!good && s.gate === 0) return;
		s.gate = good ? s.gate + 1 : 0;
		for (let k = 0; k < 30; k++) {
			const life = rand(0.4, 0.9);
			particles.push({ x: mx, y: my, vx: rand(-120, 120), vy: rand(-120, 120), life, max: life, color: good ? '#3ddc84' : '#ff5a5a', size: rand(2, 3) });
		}
		if (s.gate === terrain.gates.length) {
			s.status = 'complete';
			s.thrusting = false;
			s.gain = 200 * level;
			score += s.gain;
		}
	}

	function inAir(p, u) {
		if (u.rects.some(r => inside(p, r))) return true;
		const d = u.diagonal;
		const dx = d.x2 - d.x1, dy = d.y2 - d.y1;
		const t = Math.max(0, Math.min(1, ((p.x - d.x1) * dx + (p.y - d.y1) * dy) / (dx * dx + dy * dy)));
		const ex = d.x1 + t * dx - p.x, ey = d.y1 + t * dy - p.y;
		return ex * ex + ey * ey <= d.hw * d.hw;
	}

	function inRock(p) {
		const u = terrain.underground;
		return !!u && inside(p, u.block) && !inAir(p, u);
	}

	function checkContact() {
		const s = state, c = Math.cos(s.a), sn = Math.sin(s.a);
		const at = (lx, ly) => ({ x: s.x + lx * c - ly * sn, y: s.y + lx * sn + ly * c });
		const touching = p => p.y >= groundY(p.x) || inRock(p) || (terrain.platforms || []).some(r => inside(p, r));
		if (s.y > H) return crash('Lost in the dark');
		if (s.lifting) {
			// Taking off from rest: until 20px up, touching down again just parks the craft back where it started.
			if (s.y < s.rest.y - 20) {
				s.lifting = false;
			} else {
				const down = [[-LEG_X, LEG_Y], [LEG_X, LEG_Y], [-BODY_HALF, BODY_BOTTOM], [BODY_HALF, BODY_BOTTOM]].some(([lx, ly]) => touching(at(lx, ly)));
				if (down && s.vy > 0) Object.assign(s, s.rest, { vx: 0, vy: 0, resting: true, lifting: false });
				return;
			}
		}

		const shell = [[-BODY_HALF, -BODY_HALF], [BODY_HALF, -BODY_HALF], [-BODY_HALF, BODY_BOTTOM], [BODY_HALF, BODY_BOTTOM], [0, -BODY_HALF - 6], [-LEG_X, LEG_Y], [LEG_X, LEG_Y]].map(([lx, ly]) => at(lx, ly));
		if (terrain.transport) {
			if (shell.some(touching)) return crash('The craft hit the ground');
			return;
		}
		for (const o of terrain.obstacles) {
			const p = shell.find(q => hitsObstacle(q, o));
			if (p) return crash(o.lowMsg && p.y > o.splitY ? o.lowMsg : o.msg);
		}

		if (shell.slice(0, 5).some(touching)) return crash('The hull hit the surface');
		const feet = [-LEG_X, LEG_X].map(lx => at(lx, LEG_Y)).filter(touching);
		if (feet.length === 0) return;

		if (terrain.spots) return spotLanding(feet);
		const pad = terrain.pad;
		if (!feet.every(p => p.x >= pad.x0 && p.x <= pad.x1)) return crash('Missed the landing pad');
		const lim = limits();
		if (Math.abs(s.vy) > lim.descent) return crash('Landed too hard');
		if (Math.abs(s.vx) > lim.drift) return crash('Sliding too fast');
		if (Math.abs(s.a) > lim.tilt) return crash('Landed at too steep an angle');
		touchdown();
	}

	// Taxi: a good landing on any spot parks the craft there, then picks up or drops off a fare.
	function spotLanding(feet) {
		const s = state, lim = limits();
		const spot = terrain.spots.find(p => feet.every(f => f.x >= p.x0 && f.x <= p.x1 && f.y - p.y > -2 && f.y - p.y < 14));
		if (!spot) return crash('Landed off the taxi pads');
		if (Math.abs(s.vy) > lim.descent) return crash('Landed too hard');
		if (Math.abs(s.vx) > lim.drift) return crash('Sliding too fast');
		if (Math.abs(s.a) > lim.tilt) return crash('Landed at too steep an angle');
		Object.assign(s, { y: spot.y - LEG_Y, a: 0, vx: 0, vy: 0, resting: true, lifting: false, thrusting: false });
		s.rest = { x: s.x, y: s.y, a: 0 };
		const f = spot.fare, burst = color => {
			for (let i = 0; i < 30; i++) {
				const life = rand(0.5, 1);
				particles.push({ x: (spot.x0 + spot.x1) / 2, y: spot.y - 10, vx: rand(-110, 110), vy: rand(-150, -20), life, max: life, color, size: rand(2, 3) });
			}
		};
		if (spot.kind === 'pad' && s.riding === f) {
			s.fares[f] = 'dropped';
			s.riding = null;
			s.dropped++;
			burst(FARE_COLORS[f]);
			if (s.dropped === 3) deliver();
		} else if (spot.kind === 'stand' && !s.riding && s.fares[f] === 'waiting') {
			s.fares[f] = 'riding';
			s.riding = f;
			burst('#ffffff');
		}
	}

	// Floating fares: come within pickR of one, slower than pickSpeed, with nobody aboard, to take it on.
	function checkFloaters() {
		const s = state, F = terrain.floaters, speed = Math.hypot(s.vx, s.vy);
		s.hint = '';
		if (s.riding) return;
		for (const f of F.fares) {
			if (s.fares[f.fare] !== 'waiting' || Math.hypot(s.x - f.x, s.y - (floatY(f) - 10)) > F.pickR) continue;
			if (speed > F.pickSpeed) { s.hint = 'SLOW DOWN'; continue; }
			s.fares[f.fare] = 'riding';
			s.riding = f.fare;
			for (let i = 0; i < 24; i++) {
				const life = rand(0.4, 0.8);
				particles.push({ x: f.x, y: floatY(f), vx: rand(-90, 90), vy: rand(-90, 90), life, max: life, color: FARE_COLORS[f.fare], size: 2 });
			}
			return;
		}
	}

	// Floating fares bob gently; each is a little out of step with its neighbour.
	function floatY(f) { return f.y + 4 * Math.sin(performance.now() / 500 + f.x / 30); }

	function crash(reason) {
		const s = state;
		s.status = 'crashed';
		s.reason = reason;
		s.thrusting = false;
		const colors = ['#ffb347', '#ff5a3c', '#9aa3b5', '#ffffff'];
		for (let i = 0; i < 60; i++) {
			const life = rand(0.6, 1.4);
			particles.push({ x: s.x, y: s.y, vx: rand(-220, 220), vy: rand(-260, 40), life, max: life, color: colors[i % colors.length], size: rand(1.5, 3.5) });
		}
	}

	// m overrides the measured touchdown (descent vy, drift vx, tilt a, centre 0-1) for landings not on a flat pad.
	function touchdown(m) {
		const s = state, pad = terrain.pad;
		const half = (pad.x1 - pad.x0) / 2, lim = limits();
		const t = m || { vy: s.vy, vx: s.vx, a: s.a, centre: clamp01(1 - Math.abs(s.x - (pad.x0 + pad.x1) / 2) / half) };
		const parts = {
			descent: Math.round(200 * clamp01(1 - Math.abs(t.vy) / lim.descent)),
			drift: Math.round(150 * clamp01(1 - Math.abs(t.vx) / lim.drift)),
			tilt: Math.round(150 * clamp01(1 - Math.abs(t.a) / lim.tilt)),
			centre: Math.round(100 * t.centre),
		};
		const skill = parts.descent + parts.drift + parts.tilt + parts.centre;
		const ratio = skill / 600;
		s.rating = ratio >= 0.85 ? 'PERFECT' : ratio >= 0.65 ? 'GREAT' : ratio >= 0.45 ? 'GOOD' : 'ROUGH';
		s.parts = parts;
		s.base = 100 * level;
		s.gain = s.base + skill;
		s.status = 'landed';
		s.thrusting = false;
		score += s.gain;

		for (let i = 0; i < 25; i++) {
			const life = rand(0.4, 0.9);
			particles.push({ x: s.x, y: s.y + LEG_Y * (terrain.craftScale ?? 1), vx: rand(-90, 90), vy: rand(-60, -10), life, max: life, color: '#c9d1e0', size: 2 });
		}
	}

	function emitExhaust() {
		const s = state, c = Math.cos(s.a), sn = Math.sin(s.a);
		const k = terrain.craftScale ?? 1, ox = s.x - BODY_BOTTOM * k * sn, oy = s.y + BODY_BOTTOM * k * c;
		for (let i = 0; i < 3; i++) {
			const v = rand(120, 200) * k;
			particles.push({
				x: ox, y: oy,
				vx: s.vx * 0.3 - sn * v + rand(-25, 25),
				vy: s.vy * 0.3 + c * v + rand(-25, 25),
				life: 0.35, max: 0.35,
				color: Math.random() < 0.5 ? '#ffb347' : '#ff6a2a',
				size: rand(1.5, 3),
			});
		}
	}

	function updateParticles(dt) {
		for (const p of particles) {
			p.x += p.vx * dt;
			p.y += p.vy * dt;
			p.vy += 30 * dt;
			p.life -= dt;
		}
		particles = particles.filter(p => p.life > 0);
	}

	function altitude(s) {
		// The floor is the highest surface below the craft: the ground or any platform it is above.
		let floorY = terrain.underground ? terrain.pad.y : groundY(s.x);
		for (const P of terrain.platforms || []) if (s.x >= P.x && s.x <= P.x + P.w && s.y < P.y) floorY = Math.min(floorY, P.y);
		return { floorY, alt: Math.max(0, floorY - (s.y + LEG_Y)) };
	}

	// Ease the camera towards its target; zoom only applies to levels that end on a landing pad.
	function updateCamera(dt) {
		const s = state;
		if (terrain.orbit) return orbitCamera(dt);
		if (terrain.gates || terrain.transport || terrain.tow) return;
		const { floorY, alt } = altitude(s);
		// zoomSpots, if set, limits zooming in to when the craft is over one of them.
		const Z = terrain.zoomSpots, zoomable = !Z || Z.some(p => s.x >= p.x0 && s.x <= p.x1 && s.y < p.y);
		if (s.status === 'playing') {
			if (alt < ZOOM_IN_ALT && zoomable) cam.close = true;
			else if (alt > ZOOM_OUT_ALT) cam.close = false;
		}
		const tz = cam.close ? ZOOM : 1;
		let tx = W / 2, ty = H / 2;
		if (cam.close) {
			tx = s.x;
			ty = (s.y + Math.min(floorY, s.y + 200)) / 2;
		}
		const k = 1 - Math.exp(-CAM_RATE * dt);
		cam.z += (tz - cam.z) * k;
		cam.x += (tx - cam.x) * k;
		cam.y += (ty - cam.y) * k;
	}

	// Close to the Moon, zoom in on it (keeping the craft in view); pull back out once well clear.
	function orbitCamera(dt) {
		const s = state, mp = moonAt(s.t), d = Math.hypot(s.x - mp.x, s.y - mp.y) - terrain.orbit.moon.r;
		if (s.status === 'playing') {
			if (d < 70) cam.close = true;
			else if (d > 110) cam.close = false;
		}
		const tz = cam.close ? 3 : 1, tx = cam.close ? (s.x + mp.x) / 2 : W / 2, ty = cam.close ? (s.y + mp.y) / 2 : H / 2;
		const q = 1 - Math.exp(-CAM_RATE * dt);
		cam.z += (tz - cam.z) * q;
		cam.x += (tx - cam.x) * q;
		cam.y += (ty - cam.y) * q;
	}

	function drawOrbit(s) {
		const { earth: e, moon: m, land, craters } = terrain.orbit, mp = moonAt(s.t);
		// The Moon's path.
		ctx.strokeStyle = 'rgba(200, 210, 230, 0.15)';
		ctx.lineWidth = 1;
		ctx.setLineDash([3, 6]);
		ctx.beginPath();
		ctx.arc(e.x, e.y, m.R, 0, Math.PI * 2);
		ctx.stroke();
		ctx.setLineDash([]);
		// Earth: atmosphere glow, ocean, continents clipped to the disc.
		ctx.fillStyle = 'rgba(110, 170, 255, 0.18)';
		ctx.beginPath();
		ctx.arc(e.x, e.y, e.r + e.atmo, 0, Math.PI * 2);
		ctx.fill();
		ctx.save();
		ctx.beginPath();
		ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
		ctx.fillStyle = '#1f5fbf';
		ctx.fill();
		ctx.clip();
		ctx.fillStyle = '#3f9b4f';
		for (const b of land) {
			ctx.beginPath();
			ctx.arc(e.x + Math.cos(b.a) * b.d * e.r, e.y + Math.sin(b.a) * b.d * e.r, b.s * e.r, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
		// Moon with craters.
		ctx.save();
		ctx.beginPath();
		ctx.arc(mp.x, mp.y, m.r, 0, Math.PI * 2);
		ctx.fillStyle = '#b9bcc4';
		ctx.fill();
		ctx.clip();
		ctx.fillStyle = '#9a9ea8';
		for (const c of craters) {
			ctx.beginPath();
			ctx.arc(mp.x + Math.cos(c.a) * c.d * m.r, mp.y + Math.sin(c.a) * c.d * m.r, c.s * m.r, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
		if (s.status !== 'playing') return;
		// Predicted coasting path, and a ghost of the Moon where it will be at the closest pass.
		const { pts, best } = predictOrbit();
		ctx.fillStyle = 'rgba(255, 194, 71, 0.7)';
		pts.forEach(([x, y], i) => {
			if (i % 6) return;
			ctx.globalAlpha = 0.8 * (1 - i / pts.length) + 0.1;
			ctx.fillRect(x - 1, y - 1, 2, 2);
		});
		ctx.globalAlpha = 1;
		if (best.d < 120) {
			ctx.strokeStyle = 'rgba(185, 188, 196, 0.6)';
			ctx.setLineDash([3, 3]);
			ctx.beginPath();
			ctx.arc(best.mx, best.my, m.r, 0, Math.PI * 2);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = '#ffc247';
			ctx.beginPath();
			ctx.arc(best.x, best.y, 3, 0, Math.PI * 2);
			ctx.fill();
		}
	}

	function draw() {
		const s = state;
		// Keep the zoomed view inside the world.
		const z = cam.z, hw = W / (2 * z), hh = H / (2 * z);
		const cx = Math.min(W - hw, Math.max(hw, cam.x)), cy = Math.min(H - hh, Math.max(hh, cam.y));
		ctx.setTransform(scale * z, 0, 0, scale * z, scale * (W / 2 - cx * z), scale * (H / 2 - cy * z));

		const bg = ctx.createLinearGradient(0, 0, 0, H);
		bg.addColorStop(0, '#04050c');
		bg.addColorStop(1, '#161d33');
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, W, H);

		ctx.fillStyle = '#131a2b';
		ctx.beginPath();
		ctx.arc(850, 110, 70, 0, Math.PI * 2);
		ctx.fill();

		ctx.fillStyle = '#ffffff';
		for (const st of stars) {
			ctx.globalAlpha = st.b;
			ctx.fillRect(st.x, st.y, st.r, st.r);
		}
		ctx.globalAlpha = 1;

		const { pts, step, pad, obstacles, winds } = terrain;
		// Rock outlines go under the ground fill, so their bases disappear into the surface.
		for (const o of obstacles) {
			if (!o.poly) continue;
			ctx.beginPath();
			o.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
			ctx.closePath();
			ctx.fillStyle = '#262d3f';
			ctx.fill();
			ctx.strokeStyle = '#8c95aa';
			ctx.lineWidth = 2;
			ctx.stroke();
		}
		ctx.beginPath();
		ctx.moveTo(0, H);
		pts.forEach((y, i) => ctx.lineTo(i * step, y));
		ctx.lineTo(W, H);
		ctx.closePath();
		ctx.fillStyle = '#1d2230';
		ctx.fill();

		ctx.beginPath();
		pts.forEach((y, i) => (i ? ctx.lineTo(i * step, y) : ctx.moveTo(0, y)));
		ctx.strokeStyle = '#8c95aa';
		ctx.lineWidth = 2;
		ctx.stroke();

		if (terrain.underground) drawUnderground(terrain.underground);
		ctx.font = '13px ui-monospace, Menlo, Consolas, monospace';
		ctx.textAlign = 'center';
		if (!terrain.transport?.target && !terrain.gates && !terrain.tow && !terrain.spots && !terrain.orbit) {
			ctx.fillStyle = '#3ddc84';
			ctx.fillRect(pad.x0, pad.y - 3, pad.x1 - pad.x0, 3);
			ctx.fillText(terrain.transport ? 'DROP ZONE' : 'PAD', (pad.x0 + pad.x1) / 2, pad.y - 10);
		}

		for (const o of obstacles) {
			if (o.poly) continue;
			ctx.fillStyle = o.kind === 'wall' ? '#1d2230' : '#262d3f';
			ctx.fillRect(o.x, o.y, o.w, o.h);
			if (o.stroke) {
				ctx.strokeStyle = '#8c95aa';
				ctx.lineWidth = 2;
				ctx.strokeRect(o.x, o.y, o.w, o.h);
			}
		}

		drawPlatforms();
		if (terrain.spots) drawSpots(s);
		if (terrain.floaters) drawFloaters(s);
		if (terrain.movers) drawMovers();
		for (const w of winds) {
			ctx.fillStyle = 'rgba(120, 200, 255, 0.07)';
			ctx.fillRect(w.x, w.y, w.w, w.h);
			ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
			ctx.fillStyle = 'rgba(150, 210, 255, 0.55)';
			ctx.fillText(w.ax > 0 ? 'WIND >>>' : '<<< WIND', w.x + w.w / 2, w.y + w.h / 2 + 4);
		}

		if (terrain.transport) drawTransport(s);
		if (terrain.tow) drawTow(s);
		if (terrain.orbit) drawOrbit(s);
		if (terrain.gates) drawGates(s);
		if (s.status !== 'crashed') {
			drawLander(s);
			// Wrapping edges: also draw the craft on the far side while it straddles an edge.
			if (terrain.wrap) {
				const M = 30, dxs = [0], dys = [0];
				if (s.x < M) dxs.push(W); else if (s.x > W - M) dxs.push(-W);
				if (s.y < M) dys.push(H); else if (s.y > H - M) dys.push(-H);
				for (const dx of dxs) for (const dy of dys) if (dx || dy) drawLander({ ...s, x: s.x + dx, y: s.y + dy });
			}
		}

		for (const p of particles) {
			ctx.globalAlpha = Math.max(0, p.life / p.max);
			ctx.fillStyle = p.color;
			ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
		}
		ctx.globalAlpha = 1;

		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		drawHUD(s);
		drawOverlay(s);
	}

	function drawUnderground(u) {
		ctx.fillStyle = '#1d2230';
		ctx.fillRect(u.block.x, u.block.y, u.block.w, u.block.h);
		ctx.fillStyle = '#07090f';
		for (const r of u.rects) ctx.fillRect(r.x, r.y, r.w, r.h);
		const d = u.diagonal;
		ctx.strokeStyle = '#07090f';
		ctx.lineWidth = 2 * d.hw;
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo(d.x1, d.y1);
		ctx.lineTo(d.x2, d.y2);
		ctx.stroke();
		ctx.lineCap = 'butt';
	}

	function drawTransport(s) {
		const { zone: z, target: t } = terrain.transport;
		if (t) {
			ctx.fillStyle = 'rgba(255, 194, 71, 0.08)';
			ctx.fillRect(z.x, z.y, z.w, z.h);
			ctx.strokeStyle = 'rgba(255, 194, 71, 0.6)';
			ctx.lineWidth = 1.5;
			ctx.setLineDash([6, 4]);
			ctx.beginPath();
			ctx.moveTo(z.x, z.y);
			ctx.lineTo(z.x, z.y + z.h);
			ctx.moveTo(z.x + z.w, z.y);
			ctx.lineTo(z.x + z.w, z.y + z.h);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = 'rgba(255, 194, 71, 0.8)';
			ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
			ctx.textAlign = 'center';
			ctx.fillText('RELEASE', z.x + z.w / 2, 40);
			ctx.fillStyle = '#3ddc84';
			ctx.fillRect(t.x, t.y, t.w, t.h);
			ctx.textAlign = 'right';
			ctx.fillText('TARGET', t.x - 6, t.y + t.h / 2 + 4);
		} else {
			ctx.fillStyle = 'rgba(61, 220, 132, 0.12)';
			ctx.fillRect(z.x, z.y, z.w, z.h);
			ctx.strokeStyle = '#3ddc84';
			ctx.lineWidth = 1.5;
			ctx.setLineDash([6, 4]);
			ctx.strokeRect(z.x, z.y, z.w, z.h);
			ctx.setLineDash([]);
		}

		const hooked = s.loads[s.hook], end = hooked || s.tip;
		ctx.strokeStyle = '#c9d1e0';
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(s.cp.x, s.cp.y);
		const dx = end.x - s.cp.x, dy = end.y - s.cp.y, d = Math.hypot(dx, dy);
		if (d < ROD - 0.5) {
			// Slack: bow the line so its drawn length stays close to ROD.
			const sag = Math.max(Math.sqrt(3 * d * (ROD - d) / 8), (ROD - d) / 2);
			let nx = -dy / (d || 1), ny = dx / (d || 1);
			if (ny < 0) { nx = -nx; ny = -ny; }
			ctx.quadraticCurveTo((s.cp.x + end.x) / 2 + nx * sag * 2, (s.cp.y + end.y) / 2 + ny * sag * 2, end.x, end.y);
		} else {
			ctx.lineTo(end.x, end.y);
		}
		ctx.stroke();

		if (!hooked) {
			ctx.fillStyle = '#ffc247';
			ctx.beginPath();
			ctx.arc(s.tip.x, s.tip.y, 3, 0, Math.PI * 2);
			ctx.fill();
			ctx.strokeStyle = 'rgba(255, 194, 71, 0.35)';
			ctx.setLineDash([3, 4]);
			for (const l of s.loads) {
				if (l.done || l.flying || l.settling) continue;
				ctx.beginPath();
				ctx.arc(l.x, l.y, MAG_R, 0, Math.PI * 2);
				ctx.stroke();
			}
			ctx.setLineDash([]);
		}
		for (const l of s.loads) {
			if (l.gone) continue;
			ctx.fillStyle = l === hooked || l.flying || l.settling ? '#ffb347' : l.done ? '#3ddc84' : '#ffc247';
			ctx.fillRect(l.x - LOAD_R, l.y - LOAD_R, LOAD_R * 2, LOAD_R * 2);
		}
	}

	function drawPlatforms() {
		for (const P of terrain.platforms || []) {
			ctx.fillStyle = '#262d3f';
			ctx.fillRect(P.x, P.y, P.w, P.h);
			ctx.strokeStyle = '#8c95aa';
			ctx.lineWidth = 2;
			ctx.strokeRect(P.x, P.y, P.w, P.h);
		}
	}

	// Stands show their fare waiting; pads show who they are for, and the riding fare's pad is lit up.
	function drawSpots(s) {
		ctx.textAlign = 'center';
		for (const p of terrain.spots) {
			const col = FARE_COLORS[p.fare], cx = (p.x0 + p.x1) / 2, lit = p.kind === 'pad' && s.riding === p.fare;
			ctx.globalAlpha = p.kind === 'pad' && s.fares[p.fare] === 'dropped' ? 0.45 : 1;
			ctx.fillStyle = col;
			ctx.fillRect(p.x0, p.y - 3, p.x1 - p.x0, 3);
			if (p.kind === 'stand') {
				ctx.setLineDash([4, 3]);
				ctx.strokeStyle = col;
				ctx.lineWidth = 1;
				ctx.strokeRect(p.x0, p.y - 3, p.x1 - p.x0, 3);
				ctx.setLineDash([]);
			}
			ctx.font = `${lit ? 'bold ' : ''}12px ui-monospace, Menlo, Consolas, monospace`;
			ctx.fillText(p.kind === 'pad' ? `PAD ${p.fare}` : `FARE ${p.fare}`, cx, p.y - 30);
			// A passenger stands beside the stand while waiting, and beside the pad once dropped off.
			if ((p.kind === 'stand' && s.fares[p.fare] === 'waiting') || (p.kind === 'pad' && s.fares[p.fare] === 'dropped')) {
				ctx.globalAlpha = 1;
				drawPerson(p.x1 + 8, p.y, col);
			}
			if (lit) {
				ctx.strokeStyle = col;
				ctx.lineWidth = 2;
				ctx.globalAlpha = 0.5 + 0.5 * Math.sin(performance.now() / 150);
				ctx.strokeRect(p.x0 - 4, p.y - 44, p.x1 - p.x0 + 8, 44);
			}
			ctx.globalAlpha = 1;
		}
	}

	function drawFloaters(s) {
		ctx.textAlign = 'center';
		ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
		for (const f of terrain.floaters.fares) {
			if (s.fares[f.fare] !== 'waiting') continue;
			const y = floatY(f), col = FARE_COLORS[f.fare];
			// A faint bubble around each floating fare, with its letter above.
			ctx.strokeStyle = col;
			ctx.globalAlpha = 0.35;
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.arc(f.x, y - 9, 16, 0, Math.PI * 2);
			ctx.stroke();
			ctx.globalAlpha = 1;
			drawPerson(f.x, y, col);
			ctx.fillStyle = col;
			ctx.fillText(f.fare, f.x, y - 30);
		}
		if (s.hint) {
			ctx.fillStyle = '#ff5a5a';
			ctx.fillText(s.hint, s.x, s.y - 34);
		}
	}

	function drawPerson(x, footY, col) {
		ctx.fillStyle = col;
		ctx.beginPath();
		ctx.arc(x, footY - 17, 3.5, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillRect(x - 3, footY - 13, 6, 8);
		ctx.strokeStyle = col;
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.moveTo(x - 2, footY - 5); ctx.lineTo(x - 3, footY);
		ctx.moveTo(x + 2, footY - 5); ctx.lineTo(x + 3, footY);
		ctx.stroke();
	}

	function drawMovers() {
		const paints = ['#d9534f', '#5bc0de', '#f0ad4e', '#9b7fd1', '#e8e8e8'];
		for (const m of terrain.movers) {
			const sh = moverShape(m);
			if (m.type === 'lane') {
				// Asphalt, edge lines, then each vehicle with a windscreen and headlights on its leading end.
				ctx.fillStyle = '#1a1d24';
				ctx.fillRect(0, m.y, W, m.h);
				ctx.strokeStyle = '#c9b458';
				ctx.lineWidth = 1.5;
				ctx.setLineDash([18, 14]);
				ctx.beginPath();
				ctx.moveTo(0, m.y + 1);
				ctx.lineTo(W, m.y + 1);
				ctx.moveTo(0, m.y + m.h - 1);
				ctx.lineTo(W, m.y + m.h - 1);
				ctx.stroke();
				ctx.setLineDash([]);
				const front = m.speed > 0;
				sh.forEach((v, i) => {
					if (v.x > W || v.x + v.w < 0) return;
					ctx.fillStyle = paints[i % paints.length];
					ctx.fillRect(v.x, v.y, v.w, v.h);
					const fx = front ? v.x + v.w : v.x, dir = front ? -1 : 1;
					ctx.fillStyle = '#26303f';
					ctx.fillRect(fx + dir * 18 - (front ? 0 : 8), v.y + 5, 8, v.h - 10);
					ctx.fillStyle = '#fff3b0';
					ctx.fillRect(fx - (front ? 3 : 0), v.y + 3, 3, 6);
					ctx.fillRect(fx - (front ? 3 : 0), v.y + v.h - 9, 3, 6);
				});
				continue;
			}
			if (m.type === 'windmill') {
				ctx.strokeStyle = '#9fb4d9';
				ctx.lineWidth = 2 * WALL_HALF;
				ctx.lineCap = 'round';
				ctx.beginPath();
				for (const b of sh) {
					ctx.moveTo(b.x1, b.y1);
					ctx.lineTo(b.x2, b.y2);
				}
				ctx.stroke();
				ctx.lineCap = 'butt';
				ctx.fillStyle = '#c9d1e0';
				ctx.beginPath();
				ctx.arc(m.x, m.y, 7, 0, Math.PI * 2);
				ctx.fill();
			} else {
				ctx.fillStyle = '#4a3f22';
				ctx.fillRect(sh.x, sh.y, sh.w, sh.h);
				ctx.strokeStyle = '#ffc247';
				ctx.lineWidth = 2;
				ctx.strokeRect(sh.x, sh.y, sh.w, sh.h);
			}
		}
	}

	function drawTow(s) {
		const T = terrain.tow, d = T.dock, h = T.payload.half, { cp, pl } = s;
		ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
		ctx.textAlign = 'center';
		if (d) {
			ctx.fillStyle = 'rgba(61, 220, 132, 0.12)';
			ctx.fillRect(d.x, d.y, d.w, d.h);
			ctx.strokeStyle = 'rgba(61, 220, 132, 0.7)';
			ctx.lineWidth = 1.5;
			ctx.setLineDash([6, 4]);
			ctx.strokeRect(d.x, d.y, d.w, d.h);
			ctx.setLineDash([]);
			ctx.fillStyle = '#3ddc84';
			ctx.fillText('DOCK', d.x + d.w / 2, d.y - 8);
		}
		// Arrows pointing the way: into the box at the entrance, out of it at the exit.
		const arrow = (x, y, col) => {
			ctx.fillStyle = col;
			ctx.beginPath();
			ctx.moveTo(x - 28, y - 8); ctx.lineTo(x, y - 8); ctx.lineTo(x, y - 18);
			ctx.lineTo(x + 24, y); ctx.lineTo(x, y + 18); ctx.lineTo(x, y + 8); ctx.lineTo(x - 28, y + 8);
			ctx.closePath();
			ctx.fill();
		};
		if (T.entrance) arrow(T.entrance.x + 36, (T.entrance.y0 + T.entrance.y1) / 2 - 50, 'rgba(255, 194, 71, 0.8)');
		if (T.exit) {
			arrow(T.exit.x - 40, (T.exit.y0 + T.exit.y1) / 2, '#3ddc84');
			ctx.fillStyle = '#3ddc84';
			ctx.fillText('EXIT', T.exit.x - 44, (T.exit.y0 + T.exit.y1) / 2 - 28);
		}
		if (s.status === 'crashed') return;
		ctx.strokeStyle = '#9aa3b5';
		ctx.lineWidth = 3;
		ctx.beginPath();
		ctx.moveTo(cp.x, cp.y);
		ctx.lineTo(pl.x, pl.y);
		ctx.stroke();
		ctx.fillStyle = s.still > 0 ? '#3ddc84' : '#ffc247';
		ctx.fillRect(pl.x - h, pl.y - h, 2 * h, 2 * h);
		ctx.strokeStyle = '#7a5a12';
		ctx.lineWidth = 1.5;
		ctx.strokeRect(pl.x - h, pl.y - h, 2 * h, 2 * h);
	}

	function drawGates(s) {
		terrain.gates.forEach((g, i) => {
			const done = i < s.gate, next = i === s.gate;
			const color = done ? '#3ddc84' : next ? '#ffc247' : '#5c6478';
			if (g.maze) return drawMaze(g, color);
			ctx.strokeStyle = color;
			ctx.lineWidth = next ? 2.5 : 1.5;
			ctx.setLineDash(done ? [] : [6, 5]);
			ctx.beginPath();
			ctx.moveTo(g.x1, g.y1);
			ctx.lineTo(g.x2, g.y2);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = color;
			for (const [x, y] of [[g.x1, g.y1], [g.x2, g.y2]]) {
				ctx.beginPath();
				ctx.arc(x, y, 5, 0, Math.PI * 2);
				ctx.fill();
			}
			// Number the gate just beyond its first post.
			const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1);
			ctx.font = 'bold 16px ui-monospace, Menlo, Consolas, monospace';
			ctx.textAlign = 'center';
			ctx.fillText(String(i + 1), g.x1 - (g.x2 - g.x1) / len * 18, g.y1 - (g.y2 - g.y1) / len * 18 + 6);
		});
	}

	function drawMaze(g, color) {
		const b = g.box;
		ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
		ctx.fillRect(b.x, b.y, b.w, b.h);
		ctx.lineCap = 'round';
		ctx.strokeStyle = '#8c95aa';
		ctx.lineWidth = 2 * WALL_HALF;
		ctx.beginPath();
		for (const w of g.walls) {
			ctx.moveTo(w.x1, w.y1);
			ctx.lineTo(w.x2, w.y2);
		}
		ctx.stroke();
		ctx.lineCap = 'butt';
		// Chevrons in each mouth point the way through: yellow into the entry, green out of the exit.
		const chevrons = (m, col) => {
			ctx.strokeStyle = col;
			ctx.lineWidth = 2.5;
			for (let k = 0; k < 3; k++) {
				const cx = m.x - 26 + k * 18;
				ctx.beginPath();
				ctx.moveTo(cx - 5, m.y - 10);
				ctx.lineTo(cx + 5, m.y);
				ctx.lineTo(cx - 5, m.y + 10);
				ctx.stroke();
			}
		};
		const a = mid(g.entry), e = mid(g.exit);
		chevrons({ x: a.x + 20, y: a.y }, color);
		chevrons({ x: e.x - 20, y: e.y }, '#3ddc84');
		ctx.font = 'bold 14px ui-monospace, Menlo, Consolas, monospace';
		ctx.textAlign = 'center';
		ctx.fillStyle = color;
		ctx.fillText('IN', a.x, g.entry.y1 - 10);
		ctx.fillStyle = '#3ddc84';
		ctx.fillText('OUT', e.x, g.exit.y1 - 10);
		if (state.warn) {
			ctx.globalAlpha = Math.min(1, state.warn.t);
			ctx.fillStyle = '#ff5a5a';
			ctx.fillText('WRONG WAY', e.x, g.exit.y2 + 24);
			ctx.globalAlpha = 1;
		}
	}

	function drawLander(s) {
		ctx.save();
		ctx.translate(s.x, s.y);
		ctx.rotate(s.a);
		const k = terrain.craftScale ?? 1;
		ctx.scale(k, k);

		if (s.thrusting) {
			ctx.fillStyle = '#ff9a2e';
			ctx.beginPath();
			ctx.moveTo(-5, BODY_BOTTOM);
			ctx.lineTo(5, BODY_BOTTOM);
			ctx.lineTo(0, BODY_BOTTOM + 14 + Math.random() * 10);
			ctx.closePath();
			ctx.fill();
		}

		ctx.strokeStyle = '#c9d1e0';
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(-8, 4); ctx.lineTo(-LEG_X, LEG_Y);
		ctx.moveTo(8, 4); ctx.lineTo(LEG_X, LEG_Y);
		ctx.moveTo(-LEG_X - 5, LEG_Y); ctx.lineTo(-LEG_X + 5, LEG_Y);
		ctx.moveTo(LEG_X - 5, LEG_Y); ctx.lineTo(LEG_X + 5, LEG_Y);
		ctx.stroke();

		ctx.fillStyle = '#d9dee9';
		ctx.fillRect(-BODY_HALF, -BODY_HALF, BODY_HALF * 2, BODY_HALF + BODY_BOTTOM);
		ctx.fillStyle = '#3a7bd5';
		ctx.fillRect(-5, -6, 10, 6);

		ctx.strokeStyle = '#c9d1e0';
		ctx.beginPath();
		ctx.moveTo(0, -BODY_HALF);
		ctx.lineTo(0, -BODY_HALF - 6);
		ctx.stroke();
		ctx.fillStyle = '#ff5a5a';
		ctx.beginPath();
		ctx.arc(0, -BODY_HALF - 6, 2, 0, Math.PI * 2);
		ctx.fill();

		ctx.restore();
	}

	function tierColor(ratio) {
		if (ratio <= 0.5) return '#2bd96b';
		if (ratio <= 1) return '#b4ec6b';
		return '#ff5a5a';
	}

	function orbitRows(s, lim) {
		const { earth: e, moon: m } = terrain.orbit, mp = moonAt(s.t);
		const dm = Math.hypot(s.x - mp.x, s.y - mp.y), nx = (s.x - mp.x) / dm, ny = (s.y - mp.y) / dm;
		const rvx = s.vx - mp.vx, rvy = s.vy - mp.vy, closing = -(rvx * nx + rvy * ny);
		return [
			{ label: 'LEVEL', value: `${level}  ${terrain.name}` },
			{ label: 'SCORE', value: `${score}` },
			{ label: 'EARTH ALT', value: `${Math.round(Math.hypot(s.x - e.x, s.y - e.y) - e.r)}` },
			{ label: 'SPEED', value: Math.hypot(s.vx, s.vy).toFixed(1) },
			{ label: 'MOON ALT', value: `${Math.round(dm - m.r)}` },
			{ label: 'CLOSING', value: closing.toFixed(1), ratio: Math.max(0, closing) / lim.descent, limit: `/ ${lim.descent}` },
			{ label: 'MOON DRIFT', value: (rvx * -ny + rvy * nx).toFixed(1), ratio: Math.abs(rvx * -ny + rvy * nx) / lim.drift, limit: `/ ${lim.drift}` },
		];
	}

	function drawHUD(s) {
		const alt = Math.round(altitude(s).alt), lim = limits();
		const rows = terrain.orbit ? orbitRows(s, lim) : terrain.tow ? [
			{ label: 'LEVEL', value: `${level}  ${terrain.name}` },
			{ label: 'SCORE', value: `${score}` },
			{ label: 'PAYLOAD', value: `${terrain.tow.payloadMass}× craft mass` },
			...(terrain.tow.gravity ? [{ label: 'ALT', value: `${Math.round(Math.max(0, groundY(s.pl.x) - s.pl.y - terrain.tow.payload.half))}` }] : []),
			terrain.tow.dock
				? { label: 'SPEED', value: (s.plSpeed ?? 0).toFixed(1), ratio: (s.plSpeed ?? 0) / terrain.tow.dockSpeed, limit: `/ ${terrain.tow.dockSpeed} to dock` }
				: { label: 'SPEED', value: (s.plSpeed ?? 0).toFixed(1) },
		] : terrain.gates ? [
			{ label: 'LEVEL', value: `${level}  ${terrain.name}` },
			{ label: 'SCORE', value: `${score}` },
			{ label: 'SPEED', value: Math.hypot(s.vx, s.vy).toFixed(1) },
			{ label: 'SPIN', value: `${(s.spin * 180 / Math.PI).toFixed(0)}°/s` },
			terrain.gates[0].maze
				? { label: 'MAZE', value: s.gate ? 'DONE' : s.inTube === 0 ? 'INSIDE' : 'OUTSIDE' }
				: { label: 'GATES', value: `${s.gate} / ${terrain.gates.length}` },
		] : [
			{ label: 'LEVEL', value: `${level}  ${terrain.name}` },
			{ label: 'SCORE', value: `${score}` },
			{ label: 'ALT', value: `${alt}` },
			{ label: 'DESCENT', value: s.vy.toFixed(1), ratio: Math.abs(s.vy) / lim.descent, limit: `/ ${lim.descent}` },
			{ label: 'DRIFT', value: s.vx.toFixed(1), ratio: Math.abs(s.vx) / lim.drift, limit: `/ ${lim.drift}` },
			{ label: 'TILT', value: `${(Math.abs(s.a) * 180 / Math.PI).toFixed(0)}°`, ratio: Math.abs(s.a) / lim.tilt, limit: `/ ${lim.tiltDeg}°` },
		];
		ctx.font = '16px ui-monospace, Menlo, Consolas, monospace';
		ctx.textAlign = 'left';
		if (terrain.spots) {
			rows.push({ label: 'FARE', value: s.riding ? `${s.riding}  → PAD ${s.riding}` : 'none' });
			rows.push({ label: 'DROPPED', value: `${s.dropped} / 3` });
			rows.push({ label: 'TIME', value: `${s.time.toFixed(1)}s` });
		}
		if (terrain.transport) {
			rows.push({ label: 'LOAD', value: s.hook >= 0 ? 'HOOKED' : 'FREE' });
			if (s.loads.length > 1) rows.push({ label: 'CARGO', value: `${s.delivered} / ${s.loads.length}` });
		}
		rows.forEach((row, i) => {
			const y = 28 + i * 20;
			ctx.fillStyle = '#8c95aa';
			ctx.fillText(row.label, 16, y);
			ctx.fillStyle = row.ratio === undefined ? '#cfd7e6' : tierColor(row.ratio);
			ctx.fillText(row.value, 120, y);
			if (row.limit) {
				ctx.fillStyle = '#8c95aa';
				ctx.fillText(row.limit, 120 + ctx.measureText(row.value + '  ').width, y);
			}
		});
	}

	function drawOverlay(s) {
		let title = '', lines = [];
		if (s.status === 'ready') {
			title = 'LUNAR LANDER';
			lines = ['Press Space or tap to begin'];
		} else if (s.status === 'landed') {
			const p = s.parts;
			title = 'TOUCHDOWN';
			lines = [
				`${s.rating}  +${s.gain} points`,
				`Base ${s.base}  Descent ${p.descent}  Drift ${p.drift}  Tilt ${p.tilt}`,
				`Centre ${p.centre}`,
				'Press Space for the next level',
			];
		} else if (s.status === 'complete') {
			title = terrain.gates[0].maze ? 'MAZE CLEARED' : 'ALL GATES';
			lines = [`+${s.gain} points`, 'Press Space for the next level'];
		} else if (s.status === 'delivered') {
			title = 'DELIVERED';
			lines = [`+${s.gain} points`, 'Press Space for the next level'];
		} else if (s.status === 'crashed') {
			title = 'CRASHED';
			lines = [s.reason, 'Press Space to try this level again'];
		}
		if (!title) return;

		ctx.fillStyle = 'rgba(4, 5, 12, 0.82)';
		ctx.fillRect(W / 2 - 300, H / 2 - 110, 600, 220);
		ctx.strokeStyle = '#ffffff30';
		ctx.lineWidth = 1;
		ctx.strokeRect(W / 2 - 300, H / 2 - 110, 600, 220);
		ctx.textAlign = 'center';
		ctx.fillStyle = '#ffffff';
		ctx.font = 'bold 34px ui-monospace, Menlo, Consolas, monospace';
		ctx.fillText(title, W / 2, H / 2 - 55);
		ctx.font = '18px ui-monospace, Menlo, Consolas, monospace';
		ctx.fillStyle = '#cfd7e6';
		lines.forEach((line, i) => ctx.fillText(line, W / 2, H / 2 - 10 + i * 28));
	}

	function resize() {
		const dpr = window.devicePixelRatio || 1;
		const cssW = canvas.getBoundingClientRect().width || W;
		canvas.width = Math.round(cssW * dpr);
		canvas.height = Math.round(canvas.width * H / W);
		scale = canvas.width / W;
	}

	addEventListener('resize', resize);
	resize();

	addEventListener('keydown', e => {
		const k = KEYMAP[e.code];
		if (k) {
			e.preventDefault();
			keys[k] = true;
		}
		if (/^[0-9]$/.test(e.key) && !e.repeat) typed = (typed + e.key).slice(-2);
		if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !e.repeat) {
			if (typed) jumpTo(parseInt(typed, 10));
			else action();
			typed = '';
		} else if (e.code === 'Space' && !e.repeat) {
			action();
		}
		if (e.code === 'KeyR' && !e.repeat) newGame();
	});
	addEventListener('keyup', e => {
		const k = KEYMAP[e.code];
		if (k) keys[k] = false;
	});
	addEventListener('blur', () => { keys.left = keys.right = keys.thrust = false; });

	if (matchMedia('(pointer: coarse)').matches) touchBar.hidden = false;
	touchBar.querySelectorAll('button').forEach(btn => {
		const k = btn.dataset.key;
		btn.addEventListener('pointerdown', e => {
			e.preventDefault();
			keys[k] = true;
			action();
		});
		for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
			btn.addEventListener(type, () => { keys[k] = false; });
		}
	});
	canvas.addEventListener('pointerdown', action);

	let last = performance.now();
	function frame(now) {
		const dt = Math.min(0.033, (now - last) / 1000);
		last = now;
		update(dt);
		updateCamera(dt);
		draw();
		requestAnimationFrame(frame);
	}

	newGame();
	requestAnimationFrame(frame);
})();
