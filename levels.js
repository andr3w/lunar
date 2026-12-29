(() => {
	const W = 1000, H = 650;
	const GROUND_MIN = 360, GROUND_MAX = 600;

	// Edit a level by number here. Levels above 17 repeat the volcano, pillar and tunnel layouts with new seeds.
	const LEVELS = {
		1: { name: 'Do not turn', layout: 'open', peaks: 110, overPad: true },
		2: { name: 'Rolling Hills', layout: 'open', peaks: 110 },
		3: { name: 'Roofed Cave', layout: 'roofed', room: 140 },
		4: { name: 'The Volcano', layout: 'volcano' },
		5: { name: 'Pillar Run', layout: 'pillars' },
		6: { name: 'The N Tunnel', layout: 'nshape' },
		7: { name: 'Cargo Run', layout: 'transport', peaks: 90, thrustMul: 1.6 },
		8: { name: 'Cargo Haul', layout: 'transport', peaks: 90, thrustMul: 1.6, loads: 3 },
		9: { name: 'Zero-G Launch', layout: 'launch', peaks: 90, thrustMul: 0.8, loads: 3 },
		// maze: grid size and cell size in px, entry and exit rows (from 0 at the top), extra openings beyond a single route.
		10: { name: 'Tube Maze', layout: 'gates', thrustMul: 0.7, maze: { cols: 8, rows: 5, size: 100, entryRow: 2, exitRow: 2, loops: 3 } },
		// seed: 2 rebuilds level 2's hills, pad and start; limits tighten the landing (descent, drift, tilt in degrees).
		11: { name: 'Feather Touch', layout: 'open', peaks: 110, seed: 2, limits: { descent: 12, drift: 6, tilt: 5 } },
		// pole: length in px; payload: mass as a multiple of the craft's.
		12: { name: 'Heavy Tow', layout: 'tow', thrustMul: 1.6, pole: 90, payload: 25 },
		// Gravity back on: past a windmill, a sliding door, a second windmill and a sliding hatch to the pad. gravity overrides the usual level ramp.
		13: { name: 'Windmills', layout: 'mills', gravity: 40 },
		// Cross three lanes of traffic, each faster than the one below, to land on a pad up on a floating platform.
		14: { name: 'Rush Hour', layout: 'traffic', gravity: 40 },
		// Pick up fares A, B and C and land each on its own pad, in any order, one passenger at a time.
		15: { name: 'Sky Taxi', layout: 'taxi', gravity: 40 },
		// Heavy Tow with gravity: lift the payload off the ground on the stiff pole, carry it over the tower and set it down in the dock.
		// gravity here also pulls the payload, so thrust has to hold up the craft plus payload times its weight.
		16: { name: 'Heavy Lift', layout: 'lift', gravity: 25, thrustMul: 1.6, pole: 90, payload: 3, dockSpeed: 15 },
		// Start in a low circular orbit of Earth; raise the orbit to meet the Moon and land on it. The craft is drawn at scale.
		17: { name: 'Moonshot', layout: 'orbit', thrustMul: 0.6, scale: 0.45, limits: { descent: 25, drift: 15, tilt: 20 } },
	};

	function configFor(n) {
		return LEVELS[n] || LEVELS[4 + ((n - 4) % 3)];
	}

	function mulberry32(seed) {
		return () => {
			seed = (seed + 0x6D2B79F5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	// A cone with a narrow crater: the pad sits on the crater floor, and the craft starts resting on the left flank.
	function makeVolcano(rnd) {
		const N = 128, step = W / N, range = (a, b) => a + rnd() * (b - a);
		const CX = 580, BASE_Y = 560, RIM_Y = 190, FLOOR_Y = 520;
		const RIM_HALF = 95, FLOOR_HALF = 55, BASE_HALF = 400, PAD_HALF = 35, REST_D = 360;
		const noise = new Array(N + 1).fill(0);
		for (let s = N, d = 24; s > 1; s >>= 1, d *= 0.6) {
			const half = s >> 1;
			for (let i = half; i < N; i += s) noise[i] = (noise[i - half] + noise[i + half]) / 2 + range(-d, d);
		}
		const pts = noise.map((n, i) => {
			const d = Math.abs(i * step - CX);
			if (d <= FLOOR_HALF) return FLOOR_Y;
			// Inner crater wall: steep, with only light bumps so the shaft stays open.
			if (d <= RIM_HALF) return FLOOR_Y + (RIM_Y - FLOOR_Y) * (d - FLOOR_HALF) / (RIM_HALF - FLOOR_HALF) + n * 0.3;
			// Outer flank: steep near the rim, easing out to the plain.
			const t = Math.min(1, (d - RIM_HALF) / (BASE_HALF - RIM_HALF));
			return RIM_Y + (BASE_Y - RIM_Y) * (1 - (1 - t) * (1 - t)) + n;
		});
		const p0 = Math.round((CX - PAD_HALF) / step), p1 = Math.round((CX + PAD_HALF) / step);
		for (let i = p0; i <= p1; i++) pts[i] = FLOOR_Y;
		// Make the resting spot a straight stretch of slope so both feet sit flush.
		const restAt = CX - REST_D, r0 = Math.floor((restAt - 30) / step), r1 = Math.ceil((restAt + 30) / step);
		for (let i = r0 + 1; i < r1; i++) pts[i] = pts[r0] + (pts[r1] - pts[r0]) * (i - r0) / (r1 - r0);
		return {
			name: 'The Volcano', pts, step,
			pad: { x0: p0 * step, x1: p1 * step, y: FLOOR_Y },
			obstacles: [], winds: [], rnd, restAt,
		};
	}

	// A walled maze of tubes on a grid of cols x rows cells, size px each, entered on the left and left on the right.
	// It is a seeded depth-first maze (one route through) with `loops` extra openings so there are a few choices.
	function makeMaze(rnd, { cols, rows, size, entryRow, exitRow, loops }) {
		const ox = (W - cols * size) / 2, oy = (H - rows * size) / 2;
		const open = new Set(), key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
		const nbrs = i => {
			const x = i % cols, y = Math.floor(i / cols), o = [];
			if (x > 0) o.push(i - 1);
			if (x < cols - 1) o.push(i + 1);
			if (y > 0) o.push(i - cols);
			if (y < rows - 1) o.push(i + cols);
			return o;
		};
		const pick = a => a[Math.floor(rnd() * a.length)];
		const seen = new Array(cols * rows).fill(false), stack = [0];
		seen[0] = true;
		while (stack.length) {
			const c = stack[stack.length - 1], next = nbrs(c).filter(j => !seen[j]);
			if (!next.length) { stack.pop(); continue; }
			const j = pick(next);
			open.add(key(c, j));
			seen[j] = true;
			stack.push(j);
		}
		for (let k = 0; k < loops; k++) {
			const c = Math.floor(rnd() * cols * rows);
			open.add(key(c, pick(nbrs(c))));
		}

		// Collect unit wall edges, then merge each straight run into one segment.
		const hRuns = {}, vRuns = {};
		const addH = (gy, gx) => (hRuns[gy] ??= []).push(gx);
		const addV = (gx, gy) => (vRuns[gx] ??= []).push(gy);
		for (let y = 0; y < rows; y++) {
			if (y !== entryRow) addV(0, y);
			for (let x = 0; x < cols; x++) {
				const i = y * cols + x;
				if (y === 0) addH(0, x);
				if (y === rows - 1 || !open.has(key(i, i + cols))) addH(y + 1, x);
				if (x === cols - 1 ? y !== exitRow : !open.has(key(i, i + 1))) addV(x + 1, y);
			}
		}
		const seg = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
		const walls = [];
		const merge = (runs, make) => {
			for (const [line, cells] of Object.entries(runs)) {
				cells.sort((a, b) => a - b);
				let a = cells[0], b = a;
				for (const c of cells.slice(1).concat(Infinity)) {
					if (c === b + 1) { b = c; continue; }
					walls.push(make(+line, a, b + 1));
					a = b = c;
				}
			}
		};
		merge(hRuns, (gy, a, b) => seg(ox + a * size, oy + gy * size, ox + b * size, oy + gy * size));
		merge(vRuns, (gx, a, b) => seg(ox + gx * size, oy + a * size, ox + gx * size, oy + b * size));
		const ey = oy + entryRow * size, xy = oy + exitRow * size, xr = ox + cols * size;
		return {
			tube: true, maze: true, dx: 1, dy: 0, walls,
			box: { x: ox, y: oy, w: cols * size, h: rows * size },
			entry: seg(ox, ey, ox, ey + size),
			exit: seg(xr, xy, xr, xy + size),
		};
	}

	// Open space with wrapping edges and either a tube maze (cfg.maze) or three numbered gates to fly through in order.
	// Gate 3 sits between gates 1 and 2, so the route from 1 to 2 has to go around it (or across an edge).
	function makeGates(rnd, cfg) {
		const N = 128, maze = cfg.maze && makeMaze(rnd, cfg.maze);
		return {
			name: cfg.name, pts: new Array(N + 1).fill(H + 1), step: W / N,
			pad: { x0: 0, x1: 0, y: H + 1 }, obstacles: [], winds: [], rnd,
			gates: maze ? [maze] : [
				{ x1: 300, y1: 260, x2: 300, y2: 370 },
				{ x1: 760, y1: 150, x2: 870, y2: 150 },
				{ x1: 580, y1: 270, x2: 580, y2: 380 },
			],
			// The maze starts the craft just outside its entry mouth.
			start: maze ? { x: maze.box.x / 2, y: (maze.entry.y1 + maze.entry.y2) / 2, vx: 0, a: 0 } : { x: 130, y: 315, vx: 0, a: 0 },
			gravity: 0, thrustMul: cfg.thrustMul, wrap: true,
			// startSpin is in degrees per second; noSteer disables the left/right controls.
			startSpin: (cfg.startSpin ?? 0) * Math.PI / 180, noSteer: !!cfg.noSteer,
		};
	}

	// Zero gravity inside a walled box: a serpentine of three rows, right then left then right, joined at alternate ends.
	// The box is open on the left of row 1 (the way in) and the right of row 3 (the way out): tow the payload out of the exit.
	// Any part touching a wall is a crash.
	function makeTow(rnd, cfg) {
		const N = 128, T = 20, rock = (x, y, w, h) => ({ kind: 'rock', msg: 'Hit a wall', x, y, w, h, stroke: true });
		const startY = 117;
		return {
			name: cfg.name, pts: new Array(N + 1).fill(H + 1), step: W / N,
			pad: { x0: 0, x1: 0, y: H + 1 }, winds: [], rnd,
			obstacles: [
				rock(0, 0, W, T), rock(0, H - T, W, T), rock(0, 215, T, H - T - 215), rock(W - T, T, T, 435 - T),
				// Row dividers, open at the right end of row 1 and the left end of row 2.
				rock(T, 215, 730, 20), rock(250, 415, W - T - 250, 20),
			],
			tow: {
				thrustMul: cfg.thrustMul, pole: cfg.pole, payloadMass: cfg.payload, dockSpeed: cfg.dockSpeed,
				// Craft ahead of the payload, nose pointing right, so thrust tows the payload along behind it.
				start: { x: 110 + cfg.pole, y: startY, a: Math.PI / 2 },
				payload: { x: 110, y: startY, half: 13 },
				// Openings in the box: x is the edge line, y0-y1 the gap. The level ends once the payload is past the exit.
				entrance: { x: 0, y0: T, y1: 215 },
				exit: { x: W, y0: 435, y1: H - T },
			},
		};
	}

	// The payload starts sitting on the ground with the craft parked straight above it on the pole.
	// Nothing moves until the first thrust; then lift it over the tower, under the overhang, and set it down in the dock.
	function makeLift(rnd, cfg) {
		const N = 128, step = W / N, FLOOR = 560, T = 20, half = 13;
		const rock = (x, y, w, h) => ({ kind: 'rock', msg: 'Hit a wall', x, y, w, h, stroke: true });
		const startX = 120, dock = { x: 820, y: FLOOR - 70, w: 130, h: 70 };
		const flat = x => Math.abs(x - startX) < 50 || (x >= dock.x - step && x <= dock.x + dock.w + step);
		const pts = Array.from({ length: N + 1 }, (_, i) => (flat(i * step) ? FLOOR : FLOOR + (rnd() - 0.5) * 24));
		return {
			name: cfg.name, pts, step, rnd, winds: [],
			pad: { x0: 0, x1: 0, y: H + 1 },
			obstacles: [
				rock(0, 0, W, T), rock(0, T, T, FLOOR), rock(W - T, T, T, FLOOR),
				rock(400, 250, 50, FLOOR + 30 - 250),
				rock(620, T, 50, 260 - T),
			],
			tow: {
				thrustMul: cfg.thrustMul, pole: cfg.pole, payloadMass: cfg.payload, dockSpeed: cfg.dockSpeed,
				gravity: cfg.gravity, ground: true, smash: 70, parked: true,
				start: { x: startX, y: FLOOR - half - cfg.pole, a: 0 },
				payload: { x: startX, y: FLOOR - half, half },
				dock,
			},
		};
	}

	// Walls and a shelf split the screen into rooms; every way through is guarded by something moving.
	// Windmill: blades of length len spinning at speed rad/s (negative is anticlockwise) about (x, y).
	// Panel: a rect at x, y, w, h when shut that slides by (dx, dy) to open; it opens once per period seconds.
	function makeMills(rnd, cfg) {
		const N = 128, step = W / N, FLOOR = 600, SHELF = 420, rock = (msg, x, y, w, h) => ({ kind: 'rock', msg, x, y, w, h, stroke: true });
		const pad = { x0: 820, x1: 920, y: FLOOR };
		const pts = Array.from({ length: N + 1 }, (_, i) => (i * step >= pad.x0 - step && i * step <= pad.x1 + step ? FLOOR : FLOOR + (rnd() - 0.5) * 16));
		return {
			name: cfg.name, pts, step, pad, winds: [], rnd, gravity: cfg.gravity,
			start: { x: 80, y: 100, vx: 0, a: 0 },
			obstacles: [
				rock('Hit a wall', 230, 0, 30, 230), rock('Hit a wall', 230, 430, 30, FLOOR + 20 - 430),
				rock('Hit a wall', 480, 0, 30, 230), rock('Hit a wall', 480, 380, 30, FLOOR + 20 - 380),
				rock('Hit the shelf', 510, SHELF, 310, 20), rock('Hit the shelf', 920, SHELF, 80, 20),
				rock('Hit the windmill mast', 676, 0, 8, 210),
			],
			movers: [
				{ type: 'windmill', x: 245, y: 330, len: 100, blades: 3, speed: 0.6, phase: 0 },
				{ type: 'panel', x: 480, y: 230, w: 30, h: 150, dx: 0, dy: -150, period: 5, phase: 0 },
				{ type: 'windmill', x: 680, y: 210, len: 175, blades: 2, speed: -0.6, phase: 0.6 },
				{ type: 'panel', x: 820, y: SHELF, w: 100, h: 20, dx: 100, dy: 0, period: 4, phase: 1.5 },
			],
		};
	}

	// Lane: a road band from y down h px; traffic moves at speed px/s (negative is leftward).
	// pattern is one run of vehicles, each len px long followed by a gap px of empty road; it repeats along the lane.
	function makeTraffic(rnd, cfg) {
		const N = 128, step = W / N, FLOOR = 600;
		const platform = { x: 640, y: 130, w: 170, h: 20 };
		const lane = (y, speed, pattern) => ({ type: 'lane', y, h: 50, speed, pattern });
		return {
			name: cfg.name, pts: new Array(N + 1).fill(FLOOR), step, rnd, gravity: cfg.gravity,
			obstacles: [], winds: [], restAt: 150, platforms: [platform],
			pad: { x0: platform.x + 15, x1: platform.x + platform.w - 15, y: platform.y },
			// Only zoom in when over the pad, so the ground near the start never zooms the traffic out of view.
			zoomSpots: [{ x0: platform.x, x1: platform.x + platform.w, y: platform.y }],
			movers: [
				lane(470, 55, [{ len: 60, gap: 140 }, { len: 60, gap: 90 }, { len: 110, gap: 200 }]),
				lane(360, -100, [{ len: 50, gap: 170 }, { len: 90, gap: 130 }, { len: 50, gap: 240 }]),
				lane(250, 150, [{ len: 70, gap: 280 }, { len: 50, gap: 200 }, { len: 70, gap: 360 }]),
			],
		};
	}

	// Three fares float side by side in mid-air; fly up to one slowly to take it aboard, then land it on its pad.
	function makeTaxi(rnd, cfg) {
		const N = 128, step = W / N, FLOOR = 600;
		const right = { x: 760, y: 230, w: 200, h: 20 }, left = { x: 50, y: 160, w: 210, h: 20 };
		const spot = (kind, fare, x0, x1, y) => ({ kind, fare, x0, x1, y });
		const spots = [
			spot('pad', 'A', right.x + 65, right.x + 135, right.y),
			spot('pad', 'B', left.x + 70, left.x + 140, left.y),
			spot('pad', 'C', 50, 130, FLOOR),
		];
		// pickR: how close the craft's centre must come; pickSpeed: the craft must be slower than this.
		const floaters = { pickR: 30, pickSpeed: 25, fares: ['A', 'B', 'C'].map((fare, i) => ({ fare, x: 440 + i * 45, y: 330 })) };
		// Gentle bumps on the open ground, flat under the ground-level spots and the start.
		const flat = x => spots.some(p => p.y === FLOOR && x >= p.x0 - step && x <= p.x1 + step) || Math.abs(x - 480) < 40;
		const pts = Array.from({ length: N + 1 }, (_, i) => (flat(i * step) ? FLOOR : FLOOR + (rnd() - 0.5) * 14));
		return {
			name: cfg.name, pts, step, rnd, gravity: cfg.gravity, restAt: 480, winds: [],
			pad: { x0: 0, x1: 0, y: H + 1 },
			platforms: [right, left], spots, zoomSpots: spots, floaters,
			obstacles: [{ kind: 'rock', msg: 'Hit the wall', x: 290, y: 300, w: 30, h: FLOOR + 20 - 300, stroke: true }],
		};
	}

	// Earth sits in the middle with the Moon on a circular orbit around it; both pull on the craft (gm / distance squared).
	// The craft starts on a circular orbit of radius startR, moving the same way round as the Moon (clockwise on screen).
	function makeOrbit(rnd, cfg) {
		const N = 128, earth = { x: W / 2, y: H / 2, r: 40, atmo: 6, gm: 795000 };
		const moon = { r: 28, gm: 40000, R: 270, phase: -0.6 };
		moon.w = Math.sqrt(earth.gm / moon.R ** 3);
		const startR = 90, phi = Math.PI / 2, v = Math.sqrt(earth.gm / startR);
		const vx = -v * Math.sin(phi), vy = v * Math.cos(phi);
		// Land on the Moon anywhere: the "pad" is its whole surface. Continents are random blobs for the Earth's look.
		const land = Array.from({ length: 7 }, () => ({ a: rnd() * Math.PI * 2, d: rnd() * 0.7, s: 0.25 + rnd() * 0.3 }));
		const craters = Array.from({ length: 6 }, () => ({ a: rnd() * Math.PI * 2, d: rnd() * 0.7, s: 0.12 + rnd() * 0.15 }));
		return {
			name: cfg.name, pts: new Array(N + 1).fill(H + 1), step: W / N, rnd,
			pad: { x0: 0, x1: 0, y: H + 1 }, obstacles: [], winds: [], limits: cfg.limits, craftScale: cfg.scale,
			orbit: {
				earth, moon, land, craters, thrustMul: cfg.thrustMul,
				start: { x: earth.x + startR * Math.cos(phi), y: earth.y + startR * Math.sin(phi), vx, vy, a: Math.atan2(vx, -vy) },
			},
		};
	}

	function makeNShape(rnd) {
		const N = 128, step = W / N;
		const RX = 640, LX = 300, HALF = 46;
		const BLOCK_TOP = 200, RIGHT_TOP = 150, LEFT_TOP = 300, RIGHT_BOTTOM = 520, LEFT_BOTTOM = 560;
		return {
			name: 'The N Tunnel',
			pts: new Array(N + 1).fill(H + 1),
			step,
			pad: { x0: LX - 35, x1: LX + 35, y: LEFT_BOTTOM },
			obstacles: [],
			winds: [],
			underground: {
				block: { x: 120, y: BLOCK_TOP, w: 760, h: H - BLOCK_TOP },
				rects: [
					{ x: RX - HALF, y: RIGHT_TOP, w: 2 * HALF, h: RIGHT_BOTTOM - RIGHT_TOP },
					{ x: LX - HALF, y: LEFT_TOP, w: 2 * HALF, h: LEFT_BOTTOM - LEFT_TOP },
				],
				diagonal: { x1: RX, y1: RIGHT_BOTTOM, x2: LX, y2: LEFT_TOP, hw: HALF },
			},
			rnd,
		};
	}

	function makeLevel(n) {
		const cfg = configFor(n);
		const seed = cfg.seed ?? n, rnd = mulberry32(seed * 7919 + 12345);
		const range = (a, b) => a + rnd() * (b - a);
		if (cfg.layout === 'nshape') return makeNShape(rnd);
		if (cfg.layout === 'volcano') return makeVolcano(rnd);
		if (cfg.layout === 'gates') return makeGates(rnd, cfg);
		if (cfg.layout === 'tow') return makeTow(rnd, cfg);
		if (cfg.layout === 'lift') return makeLift(rnd, cfg);
		if (cfg.layout === 'orbit') return makeOrbit(rnd, cfg);
		if (cfg.layout === 'mills') return makeMills(rnd, cfg);
		if (cfg.layout === 'traffic') return makeTraffic(rnd, cfg);
		if (cfg.layout === 'taxi') return makeTaxi(rnd, cfg);

		const N = 128, step = W / N;
		const pts = new Array(N + 1);
		pts[0] = range(430, 520);
		pts[N] = range(430, 520);
		let disp = cfg.peaks ?? 110;
		for (let s = N; s > 1; s >>= 1) {
			const half = s >> 1;
			for (let i = half; i < N; i += s) pts[i] = (pts[i - half] + pts[i + half]) / 2 + range(-disp, disp);
			disp *= 0.55;
		}
		for (let i = 0; i <= N; i++) pts[i] = Math.min(GROUND_MAX, Math.max(GROUND_MIN, pts[i]));

		const padSegs = cfg.layout === 'transport' ? 11 : Math.max(5, 9 - Math.floor((seed - 1) / 2));
		const startX = {
			open: () => range(4 * step, (N - 4 - padSegs) * step),
			roofed: () => range(260, 520),
			well: () => range(350, 600),
			pillars: () => range(120, 220),
			transport: () => 760,
			launch: () => 760,
			gust: () => range(380, 600),
		}[cfg.layout]();
		const p = Math.floor(startX / step);
		let sum = 0;
		for (let i = p; i <= p + padSegs; i++) sum += pts[i];
		const padY = sum / (padSegs + 1);
		for (let i = p; i <= p + padSegs; i++) pts[i] = padY;
		const pad = { x0: p * step, x1: (p + padSegs) * step, y: padY };

		const obstacles = [], winds = [];
		let transport = null;
		const floorTop = padY + 40;
		const rect = (kind, msg, x, y, w, h, stroke) => {
			if (h > 0) obstacles.push({ kind, msg, x, y, w, h, stroke: !!stroke });
		};
		// Midpoint-displacement bumps like the ground, len + 1 values that start and end at 0, clamped to [lo, hi].
		const rough = (len, amp, lo, hi, decay = 0.7) => {
			let n = 1;
			while (n < len) n <<= 1;
			const v = new Array(n + 1).fill(0);
			for (let s = n, d = amp; s > 1; s >>= 1, d *= decay) {
				const half = s >> 1;
				for (let i = half; i < n; i += s) v[i] = (v[i - half] + v[i + half]) / 2 + range(-d, d);
			}
			return v.slice(0, len + 1).map(y => Math.min(hi, Math.max(lo, y)));
		};
		const flatten = (a, b) => {
			for (let i = Math.floor(a / step); i <= Math.ceil(b / step); i++) {
				pts[i] = Math.min(padY + 30, Math.max(padY - 30, pts[i]));
			}
		};

		switch (cfg.layout) {
			case 'transport': {
				flatten(pad.x0 - 20, pad.x1 + 20);
				const count = cfg.loads ?? 1;
				const loads = Array.from({ length: count }, (_, i) => ({ x: 190 + (i - (count - 1) / 2) * 60 }));
				transport = { thrustMul: cfg.thrustMul, loads, zone: { x: pad.x0, y: padY - 90, w: pad.x1 - pad.x0, h: 90 } };
				break;
			}
			case 'launch': {
				// Zero gravity: loads float on the left; once released in the strip they coast until they hit the wall target or miss.
				const count = cfg.loads ?? 1;
				const loads = Array.from({ length: count }, (_, i) => ({ x: 200 + i * 70, y: 240 + i * 60 }));
				const TH = 70, ty = range(60, pts[N] - TH - 60);
				// Open space: drop the ground out of sight (after placing the target, so it keeps its height).
				pts.fill(H + 1);
				transport = {
					thrustMul: cfg.thrustMul, gravity: 0, noGround: true, loads, start: { x: 80, y: 240 },
					zone: { x: 760, y: 0, w: 40, h: H },
					target: { x: W - 14, y: ty, w: 14, h: TH },
				};
				break;
			}
			case 'roofed': {
				const roofBottom = padY - cfg.room;
				const x0 = pad.x0 - 110, x1 = pad.x1 + 230, WALL = 26, ROOF = 40;
				flatten(x0, x1);
				// Roof and left wall as one rock outline, clockwise: top, right end, underside, inner face, base, outer face.
				const roofTop = roofBottom - ROOF, xa = x0 - WALL;
				const nx = Math.ceil((x1 - xa) / step), ny = Math.ceil((floorTop - roofTop) / step);
				const top = rough(nx, 16, -14, 14), under = rough(nx, 18, -18, 14);
				const face = rough(ny, 12, -8, 12), outer = rough(ny, 12, -10, 8);
				const xAt = i => xa + (x1 - xa) * i / nx, yAt = j => roofTop + (floorTop - roofTop) * j / ny;
				const poly = [];
				for (let i = 0; i <= nx; i++) poly.push([xAt(i), roofTop + top[i]]);
				poly.push([x1 + range(2, 8), (roofTop + roofBottom) / 2]);
				for (let i = nx; i >= 0; i--) if (xAt(i) >= x0) poly.push([xAt(i), roofBottom + under[i]]);
				for (let j = 0; j <= ny; j++) if (yAt(j) >= roofBottom) poly.push([x0 + face[j], yAt(j)]);
				for (let j = ny; j >= 0; j--) poly.push([xa + outer[j], yAt(j)]);
				const xs = poly.map(q => q[0]), ys = poly.map(q => q[1]);
				const bx = Math.min(...xs), by = Math.min(...ys);
				obstacles.push({
					kind: 'rock', msg: 'Hit the cave roof', lowMsg: 'Hit the cave wall', splitY: roofBottom + 12, poly,
					x: bx, y: by, w: Math.max(...xs) - bx, h: Math.max(...ys) - by,
				});
				break;
			}
			case 'well': {
				const sx0 = pad.x0 - 60, sx1 = pad.x1 + 60, WALL = 20, TOP = 170;
				flatten(sx0 - WALL, sx1 + WALL);
				rect('wall', 'Hit the shaft wall', sx0 - WALL, TOP, WALL, floorTop - TOP);
				rect('wall', 'Hit the shaft wall', sx1, TOP, WALL, floorTop - TOP);
				rect('ledge', 'Hit the ledge', sx0, 300, 80, 22, true);
				break;
			}
			case 'pillars': {
				// Flat floor; the outer pillars leave a gap under the roof and the middle one a gap above the floor,
				// with GAP small enough that the gaps never line up, so the craft has to weave up and down.
				const CEIL = padY - 210, ROOF = 26, x0 = pad.x0 - 30, x1 = W - 120, GAP = 80, WALL = 16, PW = 24;
				pts.fill(padY);
				rect('roof', 'Hit the tunnel roof', x0 - WALL, CEIL - ROOF, x1 - x0 + WALL, ROOF, true);
				rect('wall', 'Hit the tunnel wall', x0 - WALL, CEIL - ROOF, WALL, floorTop - (CEIL - ROOF));
				for (let i = 0; i < 3; i++) {
					const px = pad.x1 + 150 + i * 170;
					if (i === 1) rect('pillar', 'Hit a pillar', px, CEIL, PW, padY - GAP - CEIL);
					else rect('pillar', 'Hit a pillar', px, CEIL + GAP, PW, padY - (CEIL + GAP));
				}
				break;
			}
		}

		// overPad: start directly above the pad centre, upright and not drifting, so only thrust is needed.
		const start = cfg.overPad ? { x: (pad.x0 + pad.x1) / 2, vx: 0, a: 0 } : null;
		return { name: cfg.name, pts, step, pad, obstacles, winds, rnd, transport, start, limits: cfg.limits };
	}

	window.LunarLevels = { makeLevel };
})();
