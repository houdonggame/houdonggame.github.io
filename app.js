/**
 * Home screen of the portfolio: a name, a dock of apps, one window per app.
 *
 * - home: name & dock in the middle
 * - preview: mouse rests on an icon; dock slides down, film fills the screen
 * - page: film shrinks to the top, text rises, dock hides below the edge
 *
 * Every move runs on a spring, so it can be turned around midway. Blur works
 * like the focus of a camera: what leaves goes out of it, what comes gets
 * into it, whatever stands still is sharp.
 */
'use strict';

// tuning  ####################################################################

/** Dock shape, in widths of one icon. */
const DOCK = {
    pitch: 1.235,
    end: 0.775,          // last icon's middle to the end of the glass
    height: 1.47,
    round: 0.51,
    reach: 3,            // how far from the mouse icons still swell
    swellHome: 0.14,
    swellLow: 0.72,
    swellActive: 0.31,   // icon whose film is playing
    lowRise: 0.05,       // room for the line & the dot
    gapPx: 18,           // glass to the bottom of the screen
};

/** Times in seconds. */
const FEEL = {
    hoverS: 1,           // rest this long on an icon, then its film plays
    previewS: 10,        // film plays this long, then the page opens
    filmWaitS: 2.5,      // slow film: start counting anyway
    dockLeaveS: 0.3,
    dockEdgePx: 26,      // on a page, dock comes up this close to the bottom
    writeWaitS: 0.2,     // before the name gets written
    writeS: 1.15,        // name gets written
    writeLiftS: 0.035,   // pen goes from one stroke to the next
    soundInS: 2.6,       // sound of a film that has just come swells
    soundOutS: 0.4,
    scrubLeaveS: 2.5,    // line of a long film leaves once the mouse rests
    scrubStepS: 5,       // one arrow key on that line
};

/** How far things go out of focus; px on a screen 900 high, 0 is off. */
const BLUR = {
    nameWait: 3,         // mouse rests on an icon, its film is about to come
    wallWait: 10,
    filmWait: 5,
    name: 14,            // home screen behind an open window
    wall: 26,
    window: 60,          // window as small as its icon
    film: 18,            // film that fades in, window that gets covered
    title: 14,           // text of a page on its way in
    text: 8,
    small: 5,            // label & exit button
};

/** Whether this is Safari, or any browser on an iPhone. */
const isSafari = 'GestureEvent' in window;

/**
 * Less than that is sharp; px. Safari shows any blur below 1 px as if it were
 * 1, so things would stay soft to the very end & then jump into focus.
 */
const LEAST_BLUR = isSafari ? 0.55 : 0.1;

// helpers  ###################################################################

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const mix = (from, to, t) => from + (to - from) * t;
const ramp = (value, from, to) => clamp((value - from) / (to - from), 0, 1);
const find = (query, root = document) => root.querySelector(query);
const isAsked = (query) => window.matchMedia(query).matches;

const isCalm = isAsked('(prefers-reduced-motion: reduce)');
const isTouch = isAsked('(hover: none)');

const springs = [];

/** Number that swings to its target and keeps its speed when that changes. */
class Spring {
    /**
     * @param {number} value - where it starts
     * @param {number} responseS - time of one swing; s
     * @param {number} damping - 1 stops without overshoot
     * @param {number} fine - distance that counts as arrived
     */
    constructor(value, responseS, damping = 1, fine = 0.0005) {
        this.value = value;
        this.target = value;
        this.speed = 0;
        this.rate = 2 * Math.PI / responseS;
        this.damping = damping;
        this.fine = fine;
        this.isKept = false;    // moves even for who asked for less motion
        springs.push(this);
    }

    /** @returns {boolean} if it has arrived */
    get isStill() {
        return this.value === this.target && this.speed === 0;
    }

    /** @param {number} value - be there at once */
    jump(value) {
        this.value = value;
        this.target = value;
        this.speed = 0;
    }

    /** @param {number} dtS - time since the last frame; s */
    step(dtS) {
        if (this.isStill) {
            return;
        }
        const {rate, damping, speed} = this;
        const off = this.value - this.target;
        if (damping >= 1) {
            const push = speed + rate * off;
            const fade = Math.exp(-rate * dtS);
            this.value = this.target + (off + push * dtS) * fade;
            this.speed = (speed - rate * push * dtS) * fade;
        } else {
            const swing = rate * Math.sqrt(1 - damping * damping);
            const fade = Math.exp(-damping * rate * dtS);
            const cos = Math.cos(swing * dtS) * fade;
            const sin = Math.sin(swing * dtS) * fade / swing;
            this.value = this.target + off * cos
                + (speed + damping * rate * off) * sin;
            this.speed = speed * cos
                - (rate * rate * off + damping * rate * speed) * sin;
        }
        const left = Math.abs(this.value - this.target);
        if (left < this.fine && Math.abs(this.speed) < this.fine * 20) {
            this.jump(this.target);
        }
    }
}

// page parts  ################################################################

const root = document.documentElement;
const wall = find('#wall');
const home = find('#home');
const nameBox = find('#name');
const dock = find('#dock');
const glass = find('#glass');
const tip = find('#tip');
const line = find('#line');
const dot = find('#dot');
const exit = find('#exit');

const slide = new Spring(0, 0.55, 0.86);     // dock: 0 home, 1 bottom
const hide = new Spring(0, 0.42);            // dock: 1 below the screen
const lift = new Spring(0, 0.4);             // glass makes room for the film
const rise = new Spring(0, 0.8, 0.8);        // dock on the first visit
const lens = new Spring(0, 0.28);            // mouse swells the icons
const mouseX = new Spring(0, 0.09, 1, 0.05);
const tipShow = new Spring(0, 0.18);
const exitShow = new Spring(0, 0.38);
const ready = new Spring(0, 0.3);            // 1: a film is about to come
const dawn = new Spring(0, 1.4);             // wallpaper on the first visit
const settle = new Spring(0, 0.5);           // phone: 1 icons where they were
tipShow.isKept = true;
exitShow.isKept = true;

/** What is on screen now. */
const now = {
    mode: 'home',        // home | preview | page
    app: null,
    focus: null,         // icon the keyboard is on
    pressed: null,
    touched: null,       // phone: icon under the finger, its window is ready
    isDockUp: false,     // called up while reading a page
    tip: null,           // icon that shows its label
    top: 10,             // z-index of the front window
    isScrubbing: false,  // visitor drags along a film
};

/** Sizes that follow from the size of the screen. */
const view = {w: 0, h: 0, isGrid: false, blur: 0};

/** Where a phone's icons were when its browser showed or hid a bar. */
const last = {nameY: 0, gridY: 0, iconPx: 0, colPx: 0, rowPx: 0};

/** Icon the mouse is on. */
const hover = {
    app: null,
    sinceMs: 0,          // resting there since; 0: nothing will come of it
    over: null,          // app on screen meanwhile, none on the home screen
};

// films  #####################################################################

const ICON = {
    play: '<svg viewBox="0 0 34 34"><path d="M11 6.200C11 4.600 12.700 3.700'
        + ' 14 4.500L29 14.400C30.300 15.200 30.300 17 29 17.800L14 27.600C12.7'
        + '00 28.500 11 27.500 11 26Z"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M12 5V19M5.500 12.500L12 19L18'
        + '.500 12.500"/></svg>',
    sound: '<svg viewBox="0 0 24 24"><path d="M4 9.500V14.500H7.500L12 18.50'
        + '0V5.500L7.500 9.500Z"/><path class="waves" d="M15.500 9.200Q17.300 1'
        + '2 15.500 14.800M18.300 6.800Q21.800 12 18.300 17.200"/><path class="'
        + 'cross" d="M16 9.700L20.600 14.300M20.600 9.700L16 14.300"/></svg>',
};

/** Whether films may be heard. */
const voice = {
    isOn: !isTouch,      // on a phone only once asked for
    isHeld: false,       // browser wants a click first
    isUnlocked: false,   // a click has allowed it for all films
    quiet: 0.01,         // at 0 some browsers would object only later
};

/** Moving picture of one app, or the drawing that stands in for it. */
class Film {
    /**
     * @param {HTMLElement} stage - holds the drawing, names the files
     * @param {string} title - app's name, read out for the video
     */
    constructor(stage, title) {
        this.stage = stage;
        this.title = title;
        this.video = null;
        this.isMissing = false;
        this.isWanted = false;
        this.isHalted = isCalm;
        this.onRoll = null;    // called once the picture moves
        this.scrubber = null;  // a long film has one
        // part of the film the banner keeps: 0 top, 1 bottom
        this.focus = Number(stage.dataset.focus || 0.5);
        this.volume = Number(stage.dataset.volume || 1);
        this.level = new Spring(0, FEEL.soundInS, 1, 0.005);    // 1: loud
        this.level.isKept = true;
        this.box = document.createElement('div');
        this.box.className = 'film';
        this.box.append(...stage.children);
        // before the film: its first frame, nothing if that is black
        this.poster = null;
        if (isCalm && stage.dataset.still) {
            this.showStill();
        } else if (stage.dataset.poster) {
            this.showPicture(stage.dataset.poster);
        }
        const halt = document.createElement('div');
        halt.className = 'halt';
        halt.innerHTML = ICON.play;
        this.box.append(halt);
        stage.append(this.box);
        if ('sound' in stage.dataset) {
            this.sound = document.createElement('button');
            this.sound.type = 'button';
            this.sound.className = 'sound';
            this.sound.hidden = true;
            this.sound.innerHTML = ICON.sound;
            this.sound.addEventListener('click', () => this.turnSound());
            stage.append(this.sound);
            this.nameSound();
        }
    }

    /** @param {string} file - picture to see until the film plays */
    showPicture(file) {
        if (!this.poster) {
            this.poster = new Image();
            this.poster.alt = '';
            this.box.prepend(this.poster);
        }
        this.poster.src = file;
    }

    /** Film does not start by itself: a frame that says more than its first */
    showStill() {
        if (this.stage.dataset.still) {
            this.showPicture(this.stage.dataset.still);
        }
    }

    /** @param {string} preload - how eagerly the browser fetches it */
    load(preload) {
        if (this.isMissing) {
            return;
        }
        if (this.video) {
            this.video.preload = preload;
            return;
        }
        const video = document.createElement('video');
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('aria-label', `${this.title}, video`);
        video.tabIndex = -1;
        video.preload = preload;
        video.src = this.stage.dataset.video;
        video.addEventListener('playing', () => {
            video.classList.add('ready');
            this.stage.classList.add('filmed');
            if (this.sound) {
                this.sound.hidden = false;
            }
            this.tune();
            this.roll();
        });
        video.addEventListener('error', () => {
            // no such file yet: the drawing stays
            this.isMissing = true;
            this.video = null;
            video.remove();
            this.roll();
        });
        this.video = video;
        this.box.insertBefore(video, this.box.lastChild);
        if (this.scrubber) {
            this.scrubber.follow(video);
        }
    }

    /** Tells whoever waits that the picture moves, or never will. */
    roll() {
        const {onRoll} = this;
        this.onRoll = null;
        if (onRoll) {
            onRoll();
        }
    }

    /** @param {boolean} isWanted - whether anyone can see it */
    want(isWanted) {
        this.isWanted = isWanted;
        if (isWanted) {
            this.load('auto');
        }
        this.stage.classList.toggle('halted', this.isHalted && !!this.video);
        if (!this.video) {
            return;
        }
        if (isWanted && this.scrubber && this.scrubber.isHeld) {
            this.video.pause();    // sound stays as loud as it was
            return;
        }
        const isFading = !this.isHalted && !document.hidden
            && !this.video.muted && this.level.value > 0.02;
        if (isWanted && !this.isHalted) {
            this.play();
        } else if (isFading) {
            this.tune();         // stops once it is silent
        } else {
            this.video.pause();
            if (!this.isHalted) {
                this.level.jump(0);
            }
        }
    }

    /** Lets the film run, with sound where the browser allows it. */
    play() {
        const {video} = this;
        const isRolling = !video.paused && video.readyState > 2;
        this.setVolume();
        if (this.sound && voice.isOn && !voice.isHeld) {
            video.muted = false;
        }
        const start = video.play();
        if (start) {
            start.catch((error) => {
                if (error.name !== 'NotAllowedError' || !this.isWanted) {
                    return;
                }
                if (video.muted) {
                    // browser wants a tap even for a silent film
                    this.showStill();
                    this.halt(true);
                } else {
                    voice.isHeld = true;
                    voice.isUnlocked = false;
                    video.muted = true;
                    this.play();
                }
            });
        }
        if (isRolling) {
            this.tune();
        }
    }

    /** @returns {boolean} if it is heard, or about to be */
    get isLoud() {
        return !!this.video && !this.video.muted && this.level.target > 0;
    }

    /** Sends the sound up or down, wherever it belongs now. */
    tune() {
        const {video, level} = this;
        const target = voice.isOn && !video.muted && this.isWanted
            && !this.isHalted ? 1 : 0;
        if (target !== level.target) {
            level.target = target;
            level.rate = 2 * Math.PI
                / (target ? FEEL.soundInS : FEEL.soundOutS);
            wake();
        }
        this.nameSound();
    }

    /** Ears hear steps, not amounts: squared, the sound swells evenly. */
    setVolume() {
        const {video, level} = this;
        const volume = clamp(level.value ** 2 * this.volume, voice.quiet, 1);
        if (video.volume !== volume) {
            video.volume = volume;
        }
    }

    /** Follows the level each frame; a film that has gone silent stops. */
    hear() {
        const {video, level} = this;
        if (!video) {
            return;
        }
        this.setVolume();
        if (level.target === 0 && level.isStill) {
            if (!this.isWanted && !video.paused) {
                video.pause();
            }
            if (!voice.isOn) {
                video.muted = true;
            }
        }
    }

    /** Safari lets a film speak later only if it was touched in a click. */
    unlock() {
        if (!this.sound || this.isMissing) {
            return;
        }
        if (!this.video) {
            this.load('none');
        }
        if (this.video.muted) {
            this.video.muted = false;
            this.video.muted = true;
        }
    }

    /** @param {boolean} isHalted - whether the visitor stopped it */
    halt(isHalted) {
        this.isHalted = isHalted;
        this.want(this.isWanted);
        if (this.scrubber) {
            this.scrubber.call();
        }
    }

    /** Lets the film be heard, or not. */
    turnSound() {
        if (!this.video) {
            return;
        }
        voice.isOn = !this.isLoud;
        voice.isHeld = false;
        if (voice.isOn) {
            // sound wanted: roll, even if something had stopped it
            this.halt(false);
        }
        this.tune();
        this.level.rate = 2 * Math.PI / FEEL.soundOutS;
    }

    /** Keeps the speaker button in step with the film. */
    nameSound() {
        if (this.sound) {
            const {isLoud} = this;
            this.sound.classList.toggle('loud', isLoud);
            this.sound.setAttribute('aria-label',
                isLoud ? 'Turn sound off' : 'Turn sound on');
        }
    }

    /** Back to the first picture, silent. */
    reset() {
        this.onRoll = null;
        this.isHalted = isCalm;
        if (this.scrubber) {
            this.scrubber.reset();
        }
        this.level.jump(0);
        this.want(false);
        if (this.video) {
            this.video.muted = true;
            this.video.currentTime = 0;
        }
        this.nameSound();
    }
}

// line of a long film  #######################################################

/**
 * Tells a time the way a clock does.
 *
 * @example
 * // Returns '1:05'
 * tellTime(65);
 *
 * @param {number} timeS
 * @returns {string}
 */
function tellTime(timeS) {
    const all = Math.floor(timeS);
    return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`;
}

/** Shows how far a long film is & leads to any place in it. */
class Scrubber {
    /** @param {Film} film */
    constructor(film) {
        this.film = film;
        this.show = new Spring(0, 0.32);
        this.show.isKept = true;
        this.isFresh = false;    // mouse has moved lately
        this.isOver = false;     // mouse is on it
        this.isHeld = false;     // visitor drags it
        this.gripPx = 0;         // from the middle of the knob to the mouse
        this.goalS = null;       // where the visitor wants the film to be
        this.sentS = null;       // where it is on its way to
        this.told = '';
        this.leaveTimer = 0;
        this.box = document.createElement('div');
        this.box.className = 'scrub';
        this.box.innerHTML = '<span></span>'
            + '<div role="slider" tabindex="0"><i></i><i></i></div>'
            + '<span></span>';
        [this.past, this.whole] = this.box.querySelectorAll('span');
        this.way = find('div', this.box);
        this.way.setAttribute('aria-label', `${film.title}, position`);
        this.way.setAttribute('aria-valuemin', 0);
        this.listen();
        film.stage.append(this.box);
    }

    /** Heeds the mouse, the finger & the keyboard. */
    listen() {
        const {box, way} = this;
        way.addEventListener('pointerdown', (event) => this.grab(event));
        way.addEventListener('pointermove', (event) => {
            if (this.isHeld) {
                this.drag(event.clientX);
            }
        });
        way.addEventListener('lostpointercapture', () => this.hold(false));
        way.addEventListener('keydown', (event) => this.step(event));
        for (const type of ['focus', 'blur']) {
            way.addEventListener(type, () => this.aim());
        }
        for (const type of ['pointerenter', 'pointerleave']) {
            box.addEventListener(type, (event) => {
                this.isOver = type === 'pointerenter'
                    && event.pointerType !== 'touch';
                this.aim();
            });
        }
    }

    /** @param {HTMLVideoElement} video - line keeps up with it from now on */
    follow(video) {
        video.addEventListener('loadedmetadata', () => {
            this.mark();
            this.call();         // may come long after its page
        });
        video.addEventListener('timeupdate', () => this.mark());
        video.addEventListener('seeked', () => this.arrive());
    }

    /** @returns {number} length of the film, 0 until that is known; s */
    get lengthS() {
        const {video} = this.film;
        return (video && video.duration) || 0;
    }

    /** @returns {number} where the film is, or is about to be; s */
    get placeS() {
        const {video} = this.film;
        if (this.goalS !== null) {
            return this.goalS;
        }
        return video ? video.currentTime : 0;
    }

    /** Puts the knob & the times where the film is. */
    mark() {
        const {lengthS, placeS, way} = this;
        const past = tellTime(placeS);
        const whole = tellTime(Math.round(lengthS));
        const text = `${past} of ${whole}`;
        way.style.setProperty('--at', lengthS ? placeS / lengthS : 0);
        if (this.told !== text) {
            this.told = text;
            this.past.textContent = past;
            this.whole.textContent = whole;
            way.setAttribute('aria-valuemax', Math.round(lengthS));
            way.setAttribute('aria-valuenow', Math.floor(placeS));
            way.setAttribute('aria-valuetext', text);
        }
    }

    /** @param {number} goalS - film goes there, one jump at a time; s */
    seek(goalS) {
        // the very end would throw it back to the start
        this.goalS = clamp(goalS, 0, this.lengthS - 0.5);
        if (!this.film.video.seeking) {
            this.jump();
        }
        this.mark();
    }

    jump() {
        this.sentS = this.goalS;
        this.film.video.currentTime = this.goalS;
    }

    /** Film has got there: on to where the visitor has dragged it by now. */
    arrive() {
        if (this.goalS === this.sentS) {
            this.goalS = null;
            this.sentS = null;
        } else {
            this.jump();
        }
        this.mark();
    }

    /** Takes the knob, or brings it to the mouse first. */
    grab(event) {
        if (event.button !== 0 || !this.lengthS) {
            return;
        }
        const {left, width} = this.way.getBoundingClientRect();
        const knobX = left + width * this.placeS / this.lengthS;
        const offPx = event.clientX - knobX;
        const isOnKnob = Math.abs(offPx) < 12;
        this.gripPx = isOnKnob ? offPx : 0;
        this.way.setPointerCapture(event.pointerId);
        this.hold(true);
        if (!isOnKnob) {
            this.drag(event.clientX);
        }
    }

    /** @param {number} x - where the mouse has got to */
    drag(x) {
        const {left, width} = this.way.getBoundingClientRect();
        const part = clamp((x - this.gripPx - left) / width, 0, 1);
        this.seek(part * this.lengthS);
    }

    /** @param {boolean} isHeld - film stands still meanwhile */
    hold(isHeld) {
        const {film} = this;
        this.isHeld = isHeld;
        now.isScrubbing = isHeld;
        film.stage.classList.toggle('sought', isHeld);
        film.want(film.isWanted);
        this.call();
    }

    /** Arrow keys go a few seconds, Home & End all the way. */
    step(event) {
        const {placeS, lengthS} = this;
        const goalS = {
            ArrowLeft: placeS - FEEL.scrubStepS,
            ArrowDown: placeS - FEEL.scrubStepS,
            ArrowRight: placeS + FEEL.scrubStepS,
            ArrowUp: placeS + FEEL.scrubStepS,
            Home: 0,
            End: lengthS,
        }[event.key];
        if (goalS !== undefined && lengthS) {
            event.preventDefault();
            this.seek(goalS);
            this.call();
        }
    }

    /** Comes up, & leaves again after a while. */
    call() {
        this.isFresh = true;
        this.aim();
        clearTimeout(this.leaveTimer);
        this.leaveTimer = setTimeout(() => {
            this.isFresh = false;
            this.aim();
        }, FEEL.scrubLeaveS * 1000);
    }

    /** Stays only as long as it is of use: it lies on the picture. */
    aim() {
        // on a phone it has a place of its own below the picture
        const isShown = view.isGrid || this.isFresh || this.isOver
            || this.isHeld || this.film.isHalted
            || hasRing(this.way);
        this.show.target = isShown ? 1 : 0;
        wake();
    }

    /** @param {number} room - 0: page is shut, or the dock is in the way */
    draw(room) {
        const {style} = this.box;
        const shown = room * this.show.value;
        style.opacity = shown;
        // the keyboard finds it even while it is out of sight
        style.visibility = room > 0.01 && this.lengthS ? 'visible' : 'hidden';
        style.pointerEvents = shown > 0.5 ? 'auto' : 'none';
        style.transform = `translateY(${8 * (1 - this.show.value)}px)`;
    }

    /** Lets go of everything, for the next visit. */
    reset() {
        clearTimeout(this.leaveTimer);
        this.isFresh = false;
        this.isOver = false;
        this.isHeld = false;
        now.isScrubbing = false;
        this.goalS = null;
        this.sentS = null;
        this.film.stage.classList.remove('sought');
        this.aim();
        this.show.jump(this.show.target);
    }
}

// apps  ######################################################################

/** What comes into focus piece by piece on a page. */
const PARTS = '.stage + article :is(header h1, header .lead, header .facts,'
    + ' header .buttons), .stage + article > section';

const apps = [...document.querySelectorAll('.app')].map((link) => {
    const win = find(link.hash);
    const label = find('span', link);
    const stage = find('.stage', win);
    return {
        id: link.hash.slice(1),
        title: label.textContent,
        short: link.dataset.short || label.textContent,
        link,
        label,
        win,
        stage,
        scroll: find('.scroll', win),
        article: find('article', win),
        parts: [...win.querySelectorAll(PARTS)],
        film: stage && new Film(stage, label.textContent),
        isWhite: !('dark' in win.dataset),
        // film keeps the whole screen on its page, none of it cut off
        isWhole: !!stage && 'whole' in stage.dataset,
        more: null,                        // button that leads to the text
        hero: null,                        // size of the film on the page
        isOn: false,
        isReading: false,
        spot: {x: 0, y: 0, s: 1},          // icon on screen: middle & width
        from: {x: 0, y: 0, s: 1},          // icon the window came out of
        grow: new Spring(0, 0.58, 0.9),    // 0 icon, 1 whole screen
        show: new Spring(1, isCalm ? 0.32 : 0.55),    // fades in over another
        page: new Spring(0, 0.6),          // 0 film only, 1 page
        swell: new Spring(0, 0.34, 0.8),
    };
});

for (const app of apps.filter(({isWhole}) => isWhole)) {
    app.film.scrubber = new Scrubber(app.film);
    app.more = document.createElement('button');
    app.more.type = 'button';
    app.more.className = 'sound more';
    app.more.innerHTML = ICON.down;
    app.more.setAttribute('aria-label', `Read about ${app.title}`);
    app.more.addEventListener('click', () => app.scroll.scrollTo({
        top: app.hero.heroPx,
        behavior: isCalm ? 'auto' : 'smooth',
    }));
    app.stage.append(app.more);
}

for (const {show} of apps) {
    show.isKept = true;
}

/** @returns {boolean} if the keyboard is on an element & its ring shows */
function hasRing(element) {
    return root.classList.contains('keys')
        && element.matches(':focus-visible');
}

/** @returns {object} app a link belongs to, if any */
function findApp(link) {
    return apps.find((app) => app.link === link) || null;
}

/** Shows the line of the film on the open page, if it has one. */
function callScrubber() {
    const {app, mode} = now;
    if (mode === 'page' && app.film && app.film.scrubber) {
        app.film.scrubber.call();
    }
}

// layout  ####################################################################

/**
 * Lets the icons of a phone glide when a bar of the browser comes or goes.
 *
 * @param {string} key - one of the sizes in `last`
 * @returns {number} that size at this moment
 */
function glide(key) {
    const {value} = settle;
    return value ? mix(view[key], last[key], value) : view[key];
}

/** Works out every size from the size of the screen. */
function measure() {
    const {width: w, height: h} = home.getBoundingClientRect();
    const {isGrid: wasGrid} = view;
    for (const key of Object.keys(last)) {
        last[key] = glide(key);
    }
    settle.jump(view.isGrid && view.w === w ? 1 : 0);
    settle.target = 0;
    view.w = w;
    view.h = h;
    view.isGrid = h > w && (w <= 720 || (isTouch && w < 900));
    const {isGrid} = view;

    const nameW = isGrid ? w * 0.76 : Math.min(w * 0.564, h * 1.1, 1180);
    const nameH = nameW * 760 / 3300;
    nameBox.style.width = `${nameW}px`;

    if (isGrid) {
        view.iconPx = Math.min(w * 0.21, h * 0.105, 110);
        view.colPx = Math.min(w * 0.272, view.iconPx * 1.6);
        view.rowPx = view.iconPx * 1.31 + 30;
        const gapPx = h * 0.066;
        const all = nameH + gapPx + view.rowPx * 2 + view.iconPx * 1.31;
        view.nameY = Math.max(56, h * 0.455 - all / 2);
        view.gridY = view.nameY + nameH + gapPx;
        view.heroPx = Math.min(h * 0.47, w * 1.02);
        view.edgePx = 0;
        view.roundPx = 0;
    } else {
        view.iconPx = Math.min(w * 0.0708, h * 0.135, 118);
        view.lowPx = clamp(Math.min(w * 0.0486, h * 0.085), 40, 78);
        const gapPx = view.iconPx * 0.43;
        const dockPx = view.iconPx * DOCK.height;
        const all = nameH + gapPx + dockPx;
        view.nameY = Math.max(24, h * 0.455 - all / 2);
        view.dockEnd = view.nameY + all;
        view.heroPx = h * 0.62;
        view.edgePx = 14;
        view.roundPx = 30;
    }
    if (root.classList.toggle('grid', isGrid) !== wasGrid) {
        // phone & computer move different parts of a window
        for (const {win, scroll} of apps) {
            for (const {style} of [win, scroll]) {
                style.transform = '';
                style.clipPath = '';
                style.filter = '';
            }
        }
    }
    root.style.setProperty('--hero', `${view.heroPx}px`);
    view.blur = isCalm || pace.isSlow ? 0 : clamp(h / 900, 0.7, 1.8);
    // on a phone the film is the banner from the start
    view.filmW = view.isGrid ? w : Math.max(w, h * 16 / 9);
    view.filmH = view.isGrid ? view.heroPx : view.filmW * 9 / 16;
    root.style.setProperty('--film-w', `${view.filmW}px`);
    root.style.setProperty('--film-h', `${view.filmH}px`);
    root.style.setProperty('--edge', `${view.edgePx}px`);
    for (const app of apps) {
        app.label.textContent = isGrid ? app.short : app.title;
        const isFull = app.isWhole && !isGrid;
        app.hero = isFull ? {
            heroPx: h,
            edgePx: 0,
            roundPx: 0,
            raisePx: clearSubtitles(app.stage),
        } : view;
        app.win.classList.toggle('full', isFull);
        app.win.style.setProperty('--raise', `${app.hero.raisePx || 0}px`);
        app.win.style.setProperty('--hero', `${app.hero.heroPx}px`);
        app.win.style.setProperty('--edge', `${app.hero.edgePx}px`);
        if (app.film && app.film.scrubber) {
            app.film.scrubber.aim();
        }
    }
    makeLens();
    wake();
}

/** Measures again if the screen is not as large as it was. */
function watchSize() {
    const {width, height} = home.getBoundingClientRect();
    if (width !== view.w || height !== view.h) {
        measure();
    }
}

/**
 * Finds room for buttons above the subtitles of a film that fills the screen.
 *
 * @param {HTMLElement} stage - says how much of the picture subtitles take
 * @returns {number} how far the buttons go up; px
 */
function clearSubtitles(stage) {
    const {w, h, filmW, filmH} = view;
    const pictureH = filmH * Math.min(w / filmW, h / filmH);
    const takenPx = (h - pictureH) / 2
        + pictureH * Number(stage.dataset.subtitles || 0);
    return Math.max(takenPx + 8 - 26, 0);    // 26 below them anyway
}

/**
 * Bends the row of icons around the mouse. The mouse itself stays put.
 *
 * @param {number} at - point on the flat row; icon widths from its middle
 * @param {number} mouse - where the mouse is; same measure
 * @param {number} amount - how much bigger the icon under it gets
 * @returns {{at: number, size: number}} where it lands & how big it is
 */
function bend(at, mouse, amount) {
    const off = clamp(at - mouse, -DOCK.reach, DOCK.reach);
    const turn = Math.PI * off / DOCK.reach;
    const push = off + Math.sin(turn) * DOCK.reach / Math.PI;
    return {
        at: at + amount / 2 * push,
        size: 1 + amount / 2 * (1 + Math.cos(turn)),
    };
}

// focus  #####################################################################

/** Frame times with & without blur, to tell whether the computer keeps up. */
const pace = {
    isBlurred: false,    // whether the last frame had blur all over it
    softS: 0,            // time that frames with blur took lately, & how many
    softN: 0,
    plainS: 1 / 60,      // time that a frame without it takes
    lateRuns: 0,         // half seconds in a row that were too slow
    isSlow: false,
};

/**
 * Puts a part of the page out of focus.
 *
 * @param {HTMLElement} part
 * @param {number} px - on a screen 900 high
 */
function blur(part, px) {
    const radius = Math.round(px * view.blur * 100) / 100;
    const filter = radius < LEAST_BLUR ? 'none' : `blur(${radius}px)`;
    if (part.style.filter !== filter) {
        part.style.filter = filter;
    }
}

/** Same for a part as large as the screen, which takes the computer time. */
function blurScreen(part, px) {
    blur(part, px);
    pace.isBlurred = pace.isBlurred || px * view.blur > 1;
}

/**
 * Puts the wallpaper out of focus: mixes in a picture of it that is so already,
 * which costs a phone nothing.
 *
 * @param {number} px - on a screen 900 high, up to BLUR.wall
 */
function softenWall(px) {
    const part = view.blur && BLUR.wall ? px / BLUR.wall : 0;
    wall.style.setProperty('--soft', Math.round(part * 1000) / 1000);
}

/**
 * Gives up on blur where it keeps making the frames come late.
 *
 * @param {number} tookS - time since the last frame; s
 */
function watchPace(tookS) {
    const frameS = Math.min(tookS, 0.2);
    if (!pace.isBlurred) {
        pace.plainS = mix(pace.plainS, frameS, 0.1);
        return;
    }
    pace.isBlurred = false;
    if (!dawn.isStill) {
        return;          // page still loads: slow frames say nothing
    }
    pace.softS += frameS;
    pace.softN += 1;
    if (pace.softS > 0.5) {
        const softS = pace.softS / pace.softN;
        const isLate = softS > 0.03 && softS > pace.plainS * 1.5;
        pace.lateRuns = isLate ? pace.lateRuns + 1 : 0;
        pace.softS = 0;
        pace.softN = 0;
        if (pace.lateRuns === 2) {
            pace.isSlow = true;
            view.blur = 0;
        }
    }
}

// drawing  ###################################################################

const panel = {x: 0, y: 0, w: 0, h: 0};    // glass on screen

/** Draws the dock in one row. */
function drawRow() {
    const low = slide.value;
    const base = mix(view.iconPx, view.lowPx, low);
    const middle = view.w / 2;
    const end = mix(view.dockEnd, view.h - DOCK.gapPx, low)
        + hide.value * (base * 2.3 + DOCK.gapPx)
        + (1 - rise.value) * 70;
    const floor = end
        - base * ((DOCK.height - 1) / 2 + DOCK.lowRise * low);
    const amount = lens.value * mix(DOCK.swellHome, DOCK.swellLow, low);
    const mouse = (mouseX.value - middle) / base;
    const half = (apps.length - 1) / 2;
    const reach = half * DOCK.pitch + DOCK.end;
    let left = bend(-reach, mouse, amount).at;
    let right = bend(reach, mouse, amount).at;

    const icons = apps.map((app, i) =>
        bend((i - half) * DOCK.pitch, mouse, amount));
    apps.forEach((app, i) => {
        const size = 1 + DOCK.swellActive * app.swell.value;
        const more = size - icons[i].size;
        if (more > 0) {
            const shift = more * DOCK.pitch / 2;
            icons[i].size = size;
            icons.forEach((icon, k) => {
                icon.at += Math.sign(k - i) * shift;
            });
            left -= shift;
            right += shift;
        }
    });

    const shown = clamp(rise.value, 0, 1);
    blur(dock, 0);
    dock.style.transform = 'none';
    apps.forEach((app, i) => {
        const {at, size} = icons[i];
        const spot = app.spot;
        spot.x = middle + at * base;
        spot.y = floor - base * mix(0.5, size / 2, low);
        spot.s = base * size;
        const {style} = app.link;
        style.transform = `translate(${spot.x}px,${spot.y}px)`
            + ` scale(${spot.s / 128})`;
        style.opacity = shown;
    });

    panel.x = middle + left * base;
    panel.w = (right - left) * base;
    panel.h = base * (DOCK.height + DOCK.swellActive * lift.value);
    panel.y = end - panel.h;
    glass.style.transform = `translate(${panel.x}px,${panel.y}px)`;
    glass.style.width = `${panel.w}px`;
    glass.style.height = `${panel.h}px`;
    glass.style.borderRadius = `${base * DOCK.round}px`;
    glass.style.opacity = shown;
    drawLens(base);

    const under = (end + floor) / 2;
    drawMark(line, now.app, under, now.mode === 'preview' ? lift.value : 0);
    drawMark(dot, now.app, under, now.mode === 'page' ? 1 : 0);
}

/** Puts the line or the dot below an icon. */
function drawMark(mark, app, y, shown) {
    if (app && shown) {
        if (mark === line) {
            mark.style.width = `${app.spot.s * 0.85}px`;
            mark.style.marginLeft = `${app.spot.s * -0.425}px`;
        }
        mark.style.transform = `translate(${app.spot.x}px,${y - 2.5}px)`;
    }
    const isIdle = mark === line && !counter.isShown;
    mark.style.opacity = isIdle ? 0 : shown;
}

/** Draws the icons of a phone in rows of three. No window ever changes one. */
function drawGrid() {
    const open = Math.max(...apps.map((app) => app.isOn && app.grow.value));
    const zoom = 1 - 0.07 * open;
    const {w, h} = view;
    const iconPx = glide('iconPx');
    // in focus again before the window gets there
    blur(dock, isCovered() ? 0 : BLUR.film * ramp(open, 0.3, 1));
    dock.style.transform = `translate(${w / 2 * (1 - zoom)}px,`
        + `${h / 2 * (1 - zoom)}px) scale(${zoom})`;
    apps.forEach((app, i) => {
        const x = w / 2 + (i % 3 - 1) * glide('colPx');
        const y = glide('gridY') + Math.floor(i / 3) * glide('rowPx')
            + iconPx / 2;
        const spot = app.spot;
        spot.x = w / 2 + (x - w / 2) * zoom;
        spot.y = h / 2 + (y - h / 2) * zoom;
        spot.s = iconPx * zoom;
        const {style} = app.link;
        style.transform = `translate(${x}px,${y}px) scale(${iconPx / 128})`;
        style.opacity = clamp(rise.value, 0, 1);
    });
}

/** Draws the label over the icon that the mouse or the keyboard is on. */
function drawTip(app) {
    if (app) {
        if (tip.textContent !== app.title) {
            tip.textContent = app.title;
        }
        const {x, y, s} = app.spot;
        const over = Math.min(panel.y, y - s / 2) - 12;
        tip.style.transform = `translate(${x}px,${over}px)`
            + ' translate(-50%,-100%)';
    }
    tip.style.opacity = tipShow.value * (1 - hide.value);
    blur(tip, BLUR.small * (1 - tipShow.value));
}

/** Draws one window somewhere between its icon and the whole screen. */
function drawWindow(app) {
    const {w, h, isGrid} = view;
    const {heroPx, edgePx, roundPx} = app.hero;
    const grow = app.grow.value;
    const show = app.show.value;
    const page = app.page.value;
    const {style} = app.win;
    // on a phone all of the window goes out of focus, its edge too
    const shape = (isGrid ? app.scroll : app.win).style;
    const isStill = grow === 1 && show === 1;
    app.win.classList.toggle('still', isStill);

    if (isStill) {
        style.transform = 'none';
        shape.clipPath = 'none';
        style.opacity = 1;
    } else {
        if (app.grow.target === 0) {
            Object.assign(app.from, app.spot);
        }
        const {x, y, s} = app.from;
        const side = Math.min(w, h);
        const rest = 1 - grow;
        const cutX = (w - side) / 2 * rest;
        const cutTop = isGrid ? 0 : (h - side) / 2 * rest;
        const endY = h - (isGrid ? h - side : (h - side) / 2) * rest;
        // on a phone it ends inside the icon: nothing sticks out around it
        const into = isGrid ? 0.7 * s : s;
        const scale = mix(into / side, 1, grow) * mix(1.03, 1, show);
        const atX = mix(x, w / 2, grow) - w / 2 * scale;
        const atY = mix(y, h / 2, grow) - (cutTop + endY) / 2 * scale;
        const round = (isGrid ? ramp(rest, 0, 0.2) * mix(s * 0.25, 44, grow)
            : Math.max(rest, 0) * (s * 0.25 + 60 * grow)) / scale;
        style.transform = `translate(${atX}px,${atY}px) scale(${scale})`;
        // counts from the top: a browser's bar may have taken some of the end
        shape.clipPath = `inset(${cutTop}px ${cutX}px calc(100% - ${endY}px)`
            + ` round ${round}px)`;
        // melts into its icon
        style.opacity = show * (isGrid ? ramp(grow, 0.04, 0.3)
            : ramp(grow, 0, 0.24));
    }
    focusWindow(app);
    if (!app.stage) {
        return;
    }

    const end = (h - edgePx - heroPx) * page;
    const edge = edgePx * page;
    app.stage.style.clipPath = page === 0 ? 'none'
        : `inset(${edge}px ${edge}px ${end}px round ${roundPx * page}px)`;
    app.film.box.style.transform = frameFilm(app, page);
    app.stage.style.setProperty('--page', page);
    const {sound, scrubber} = app.film;
    if (sound) {
        // lower right corner of the film, however large that is
        const low = app.hero === view ? h - 12 - edgePx - heroPx
            : app.hero.raisePx;
        sound.style.transform = `translateY(${low * (1 - page)}px)`;
        showButton(sound, exitShow.value * ramp(grow, 0.8, 1));
    }
    if (app.more) {
        showButton(app.more, ramp(page, 0.7, 1));
    }
    if (scrubber) {
        scrubber.draw(ramp(page, 0.7, 1) * ramp(grow, 0.8, 1) * hide.value);
    }
    app.article.style.opacity = page === 0 ? 0 : 1;
}

/** @param {number} shown - 0 cannot be clicked either */
function showButton(button, shown) {
    button.style.opacity = shown;
    button.style.visibility = shown > 0.01 ? 'visible' : 'hidden';
}

/** Brings a window into focus as it grows, or out as another covers it. */
function focusWindow(app) {
    const {grow, show, scroll} = app;
    const front = now.app;
    let px = BLUR.window * Math.max(1 - grow.value, 0) ** 1.5
        + BLUR.film * (1 - show.value);
    if (front && front !== app) {
        px += BLUR.film * front.grow.value * front.show.value;
    }
    if (hover.over === app) {
        px += BLUR.filmWait * ready.value;
    }
    if (view.isGrid) {
        blurScreen(app.win, px);
        return;
    }
    blurScreen(scroll, px);
    // a bit larger meanwhile, or its blurred edge would show
    const more = 4 * px * view.blur / Math.min(view.w, view.h);
    scroll.style.transform = more < 0.001 ? 'none' : `scale(${1 + more})`;
}

/**
 * Fits a film to the whole screen, or as wide as it is to the banner.
 *
 * @param {object} app
 * @param {number} page - 0 whole screen, 1 banner
 * @returns {string} CSS transform of the film
 */
function frameFilm(app, page) {
    const {w, h, filmW, filmH} = view;
    if (view.isGrid) {
        return 'none';
    }
    if (app.isWhole) {
        const all = Math.min(w / filmW, h / filmH);
        return `translate(${(w - filmW * all) / 2}px,`
            + `${(h - filmH * all) / 2}px) scale(${all})`;
    }
    const {heroPx, edgePx} = app.hero;
    const {focus} = app.film;
    const fit = Math.max((w - 2 * edgePx) / filmW, heroPx / filmH);
    const scale = mix(1, fit, page);
    const x = (w - filmW * scale) / 2;
    const y = mix((h - filmH) * focus,
        edgePx + (heroPx - filmH * fit) * focus, page);
    return `translate(${x}px,${y}px) scale(${scale})`;
}

/** @returns {boolean} if the front window hides all that is behind it */
function isCovered() {
    const {app} = now;
    return !!app && app.grow.value === 1 && app.show.value === 1;
}

/** Draws name, wallpaper & the button that leads back to them. */
function drawHome() {
    const away = view.isGrid
        ? Math.max(...apps.map((app) => app.isOn && app.grow.value))
        : slide.value;
    const wait = hover.over ? 0 : ready.value;
    const gone = clamp(away, 0, 1);
    const dark = 1 - dawn.value;
    const nameY = glide('nameY') - 26 * away;
    nameBox.style.transform = `translate(-50%,${nameY}px)`
        + ` scale(${1 - 0.06 * away})`;
    nameBox.style.opacity = (1 - ramp(away, 0, 0.75)) * (1 - 0.15 * wait);
    blur(nameBox, mix(BLUR.nameWait * wait, BLUR.name, gone));
    wall.style.transform = `scale(${1 + 0.07 * Math.max(away, dark)})`;
    wall.style.opacity = dawn.value;
    home.style.visibility = isCovered() ? 'hidden' : 'visible';
    wall.style.visibility = home.style.visibility;
    softenWall(isCovered() ? 0 : Math.max(BLUR.wall * dark,
        mix(BLUR.wallWait * wait, BLUR.wall, gone)));

    const app = now.app;
    const inset = view.isGrid ? 14
        : 26 + 12 * (app && app.stage && !app.isWhole ? app.page.value : 0);
    const shown = exitShow.value;
    exit.style.transform = `translate(${inset}px,${inset}px)`
        + ` scale(${mix(0.8, 1, shown)})`;
    exit.style.opacity = shown;
    exit.style.visibility = shown > 0.01 ? 'visible' : 'hidden';
    blur(exit.firstElementChild, BLUR.small * (1 - shown));
}

// frame loop  ################################################################

let frame = 0;
let lastMs = 0;

/** Starts the loop unless it runs already. */
function wake() {
    if (!frame) {
        lastMs = 0;
        frame = requestAnimationFrame(tick);
    }
}

/** One frame: move every spring, then draw. */
function tick(timeMs) {
    const tookS = lastMs ? (timeMs - lastMs) / 1000 : 1 / 120;
    const dtS = Math.min(tookS, 0.05);
    lastMs = timeMs;
    const wasTravelling = isTravelling();
    const isArriving = !!now.app && !hasArrived(now.app);
    watchPace(tookS);
    watchMouse();
    watchRest(timeMs);
    for (const spring of springs) {
        if (isCalm && !spring.isKept) {
            spring.jump(spring.target);
        } else {
            spring.step(dtS);
        }
    }
    if (view.isGrid) {
        drawGrid();
    } else {
        drawRow();
    }
    drawTip(now.tip);
    for (const app of apps) {
        if (app.isOn) {
            drawWindow(app);
        }
        if (app.film) {
            app.film.hear();
        }
    }
    drawHome();
    tidy();
    if (wasTravelling && !isTravelling()) {
        watchHover();
    }
    if (isArriving && hasArrived(now.app)) {
        playFilms();
    }
    const isMoving = hover.sinceMs || springs.some(({isStill}) => !isStill);
    frame = isMoving ? requestAnimationFrame(tick) : 0;
}

/** Closes windows nobody sees any more, lets the front one scroll. */
function tidy() {
    const front = now.app;
    for (const app of apps) {
        if (!app.isOn) {
            continue;
        }
        const isGone = (app.grow.target === 0 && app.grow.value < 0.002)
            || (app.show.target === 0 && app.show.value < 0.002);
        if (app !== front && app !== now.touched && (isCovered() || isGone)) {
            shut(app);
            continue;
        }
        // stays that way until it is shut: to change it means to paint it anew
        app.isReading = app.isReading || !app.stage || app.page.value > 0.9;
        app.win.classList.toggle('reads', app.isReading);
    }
}

// windows  ###################################################################

/** Sets a window up, still invisible inside its icon. */
function prepare(app) {
    if (app.isOn) {
        return;
    }
    app.isOn = true;
    app.win.classList.add('on');
    app.scroll.scrollTop = 0;
    app.grow.jump(0);
    app.show.jump(1);
    app.page.jump(view.isGrid ? 1 : 0);    // a phone goes straight to the page
    drawWindow(app);
}

/** Puts a window in front. */
function bring(app) {
    prepare(app);
    now.top += 1;
    app.win.style.zIndex = now.top;
    app.win.inert = false;
}

/**
 * Has a window drawn while the finger is still on its icon, so that nothing is
 * left to do once it moves.
 */
function readyWindow(app) {
    now.touched = app;
    if (!app.isOn) {
        prepare(app);
        app.win.inert = true;    // the tap is meant for the icon
        wake();
    }
}

/** Takes a window off the screen & back to how it was. */
function shut(app) {
    app.isOn = false;
    app.isReading = false;
    app.win.classList.remove('on', 'reads');
    if (app.film) {
        app.film.reset();
    }
    for (const part of app.parts) {
        partWatcher.unobserve(part);
        part.classList.remove('unseen');
    }
    wake();
}

/** Sends every spring where the present state wants it. */
function aim() {
    const {mode, app: front} = now;
    const isHome = mode === 'home';
    slide.target = isHome ? 0 : 1;
    hide.target = mode === 'page' && !now.isDockUp ? 1 : 0;
    lift.target = mode === 'preview' ? 1 : 0;
    exitShow.target = isHome ? 0 : 1;
    for (const app of apps) {
        const isFront = app === front;
        app.swell.target = mode === 'preview' && isFront ? 1 : 0;
        if (app.stage) {
            app.article.inert = !(isFront && mode === 'page');
        }
        if (app.isOn && isHome) {
            app.win.inert = true;
        }
    }
    dock.classList.toggle('reading', !!front && front.isWhite
        && (mode === 'page' || !front.stage));
    shadeExit();
    playFilms();
    wake();
}

/** Plays the film that can be seen, stops the others. */
function playFilms() {
    for (const app of apps) {
        if (app.film && (app.isOn || app.film.isWanted)) {
            const isSeen = app === now.app && now.mode !== 'home'
                && (now.mode === 'preview'
                    || app.scroll.scrollTop < app.hero.heroPx);
            app.film.want(isSeen && hasArrived(app) && !document.hidden);
        }
    }
}

/**
 * A film that starts holds up a phone for some frames: it has to wait until its
 * window stands still.
 *
 * @returns {boolean} if a window is as good as open
 */
function hasArrived(app) {
    return !view.isGrid || app.grow.value > 0.99;
}

/** Darkens the exit button wherever it lies on white. */
function shadeExit() {
    const {app, mode} = now;
    if (app) {
        const isOnFilm = app.stage && (mode !== 'page'
            || app.scroll.scrollTop < app.hero.heroPx - 50);
        exit.classList.toggle('dark', !isOnFilm && app.isWhite);
    }
}

/** Counts the seconds of a preview, shown as the line below its icon. */
const counter = {
    run: null,
    waitTimer: 0,
    isShown: false,

    /** @param {object} app - its page opens when the time is up */
    start(app) {
        this.stop();
        if (isCalm) {
            return;
        }
        const begin = () => {
            clearTimeout(this.waitTimer);
            if (this.run || now.app !== app || now.mode !== 'preview') {
                return;
            }
            this.run = line.firstElementChild.animate(
                [{transform: 'scaleX(0)'}, {transform: 'scaleX(1)'}],
                {duration: FEEL.previewS * 1000, fill: 'both'});
            this.run.onfinish = () => openPage(app);
            this.sync();
        };
        this.isShown = !!app.stage;
        if (!app.film || app.film.isMissing) {
            begin();
        } else {
            app.film.onRoll = begin;
            this.waitTimer = setTimeout(begin, FEEL.filmWaitS * 1000);
        }
    },

    stop() {
        clearTimeout(this.waitTimer);
        if (this.run) {
            this.run.cancel();
            this.run = null;
        }
        this.isShown = false;
    },

    /** Waits while nobody looks, or while another film is about to come. */
    sync() {
        if (this.run) {
            this.run[document.hidden || hover.sinceMs ? 'pause' : 'play']();
        }
    },
};

// moves between states  ######################################################

/** Film of an app fills the screen, dock goes to the bottom. */
function preview(app) {
    if (now.mode === 'page' || view.isGrid || app === now.app) {
        return;
    }
    const isSwitch = now.mode === 'preview';
    now.mode = 'preview';
    now.app = app;
    bring(app);
    app.scroll.scrollTop = 0;
    app.page.target = 0;
    if (isSwitch || isCalm) {
        fadeIn(app);
    } else {
        growOut(app);
    }
    counter.start(app);
    aim();
}

/**
 * Opens the page of an app.
 *
 * @param {object} app
 * @param {boolean} isNew - whether to put it into the browser's history
 */
function openPage(app, isNew = true) {
    counter.stop();
    if (now.mode === 'page' && now.app === app) {
        app.scroll.scrollTo({top: 0, behavior: isCalm ? 'auto' : 'smooth'});
        return;
    }
    const isShowing = now.app === app;
    const isOver = now.app !== null;
    now.mode = 'page';
    now.app = app;
    now.isDockUp = isOver && isOnDock();
    bring(app);
    if (isShowing) {
        app.page.target = 1;
    } else {
        app.page.jump(1);
        if (isCalm) {
            fadeIn(app);
        } else {
            growOut(app);
        }
    }
    setUpParts(app, !isShowing && app.grow.value < 1);
    aim();
    callScrubber();
    name(app);
    if (isNew) {
        history.pushState(null, '', `#${app.id}`);
    }
    find('h1', app.win).focus({preventScroll: true});
}

/**
 * Back to the name & the dock in the middle.
 *
 * @param {boolean} isNew - whether to put it into the browser's history
 */
function goHome(isNew = true) {
    const {app, mode} = now;
    if (mode === 'home') {
        return;
    }
    counter.stop();
    now.mode = 'home';
    now.app = null;
    now.isDockUp = false;
    for (const other of apps) {
        if (other.isOn && (other !== app || isCalm)) {
            other.show.target = 0;
        }
    }
    if (!isCalm) {
        app.grow.target = 0;
    }
    disarm();
    aim();
    name(null);
    if (isNew && mode === 'page') {
        history.pushState(null, '', location.pathname + location.search);
    }
    app.link.focus({preventScroll: true});
}

/** Window comes out of its icon. */
function growOut(app) {
    Object.assign(app.from, app.spot);
    app.grow.target = 1;
    app.show.target = 1;
}

/** Window fades in over whatever is there. */
function fadeIn(app) {
    if (app.show.value === 1) {
        app.show.jump(0);
    }
    app.grow.jump(1);
    app.show.target = 1;
}

const partWatcher = new IntersectionObserver(showParts,
    {rootMargin: '0px 0px -5% 0px'});
const seen = new WeakSet();       // parts that have come into focus before

/**
 * Hides the parts of a page until they come on screen.
 *
 * @param {object} app
 * @param {boolean} isCarried - whether the window brings the first ones along
 */
function setUpParts(app, isCarried) {
    if (isCalm) {
        return;
    }
    for (const part of app.parts) {
        const isFirst = part.offsetTop < view.h;
        if (isFirst ? !isCarried : !seen.has(part)) {
            part.classList.add('unseen');
            partWatcher.observe(part);
        }
    }
}

/** Brings the parts that came on screen into focus, one after another. */
function showParts(entries) {
    const parts = entries.filter(({isIntersecting}) => isIntersecting)
        .map(({target}) => target);
    // the first ones wait until the film above has made room
    let delayMs = parts.some((part) => part.tagName === 'H1') ? 170 : 0;
    parts.forEach((part, i) => {
        const isTitle = part.tagName === 'H1';
        const px = (isTitle ? BLUR.title : BLUR.text) * view.blur;
        const lowPx = isTitle ? 34 : 22;
        const sharp = px > LEAST_BLUR ? 1 - LEAST_BLUR / px : 0;
        partWatcher.unobserve(part);
        part.classList.remove('unseen');
        seen.add(part);
        part.animate(
            [{
                opacity: 0,
                filter: `blur(${px}px)`,
                transform: `translateY(${lowPx}px)`,
            },
            {filter: `blur(${LEAST_BLUR}px)`, offset: sharp},
            {filter: 'none', offset: sharp},
            {opacity: 1, filter: 'none', transform: 'none'}],
            {
                delay: delayMs,
                duration: isTitle ? 900 : 800,
                easing: 'cubic-bezier(.23,1,.32,1)',    // --out in style.css
                fill: 'backwards',
            });
        delayMs += Math.max(80 - 15 * i, 35);
    });
}

/** Names the browser tab after what is open. */
function name(app) {
    document.title = app ? `${app.title} | Houdong Pan` : 'Houdong Pan';
}

/** First click or key: from now on the browser lets films be heard. */
function allowSound(event) {
    // Esc does not count for the browser
    if (voice.isUnlocked || !voice.isOn || event.key === 'Escape') {
        return;
    }
    voice.isUnlocked = true;
    voice.isHeld = false;
    apps.forEach(({film}) => film && film.unlock());
    // the speaker button does the rest itself
    if (!event.target.closest('.sound:not(.more)')) {
        playFilms();
    }
}

/** Shows what the address asks for, eg after the back button. */
function route() {
    const app = apps.find(({id}) => `#${id}` === location.hash);
    if (app) {
        openPage(app, false);
    } else {
        goHome(false);
    }
}

// mouse  #####################################################################

const mouse = {
    x: 0,
    y: 0,
    isIn: false,
    isArmed: true,       // off when icons came to the mouse, not it to them
    restX: 0,
    restY: 0,
};
let dockTimer = 0;

/** @returns {boolean} if the dock is on its way up or down */
function isTravelling() {
    return Math.abs(slide.target - slide.value) > 0.12;
}

/** @returns {object} app whose icon is at that point, if any */
function hit(x, y) {
    if (view.isGrid || hide.value > 0.5 || rise.value < 0.5) {
        return null;
    }
    const isLow = slide.value > 0.5;
    return apps.find(({spot}) => {
        const side = isLow ? spot.s * DOCK.pitch / 2 : spot.s / 2 + 6;
        const end = isLow ? view.h : spot.y + side;
        return Math.abs(x - spot.x) <= side
            && y >= spot.y - spot.s / 2 - 6 && y <= end;
    }) || null;
}

/** @returns {boolean} if the mouse is on the dock, give or take */
function isOnDock(sparePx = 0) {
    const isLow = slide.value > 0.5;
    const end = isLow ? view.h : panel.y + panel.h;
    return mouse.isIn && !view.isGrid && hide.value < 0.9
        && mouse.x > panel.x - sparePx
        && mouse.x < panel.x + panel.w + sparePx
        && mouse.y > panel.y - sparePx && mouse.y <= end + sparePx;
}

/** Forgets where the mouse is until it moves again, eg icons will move. */
function disarm() {
    hover.app = null;
    hover.sinceMs = 0;
    mouse.isArmed = false;
    mouse.restX = mouse.x;
    mouse.restY = mouse.y;
}

/** Mouse takes over from the keyboard: no more ring around an icon. */
function dropFocus() {
    if (now.focus) {
        now.focus.link.blur();
    }
}

/** Follows the mouse each frame, since the dock moves below it too. */
function watchMouse() {
    const isOn = mouse.isArmed && !isTravelling() && isOnDock();
    if (lens.value < 0.02) {
        mouseX.jump(mouse.x);
    } else if (isOn) {
        mouseX.target = mouse.x;
    }
    lens.target = isOn ? 1 : 0;
    const app = isOn ? hit(mouse.x, mouse.y) : null;
    glass.style.cursor = app ? 'pointer' : '';
    const named = app || now.focus
        || (now.mode === 'preview' ? now.app : null);
    tipShow.target = named && !view.isGrid ? 1 : 0;
    now.tip = named || now.tip;
}

/** Notes which icon the mouse is on, & since when. */
function watchHover() {
    const isReady = mouse.isIn && mouse.isArmed && !isTravelling();
    const app = isReady ? hit(mouse.x, mouse.y) : null;
    if (app === hover.app) {
        return;
    }
    hover.app = app;
    hover.sinceMs = 0;
    if (app && app !== now.app && now.mode !== 'page' && !now.pressed) {
        hover.sinceMs = performance.now();
        hover.over = now.app;
        if (app.film) {
            app.film.load('auto');
        }
    }
    counter.sync();
    wake();
}

/**
 * Lets the screen go out of focus while the mouse rests on an icon, then
 * plays its film.
 *
 * @param {number} timeMs - time of this frame; ms
 */
function watchRest(timeMs) {
    const restS = hover.sinceMs ? (timeMs - hover.sinceMs) / 1000 : 0;
    const part = clamp(restS / FEEL.hoverS, 0, 1);
    ready.target = part * part;
    if (part === 1) {
        hover.sinceMs = 0;
        preview(hover.app);
    }
}

/** On a page, calls the dock up at the bottom edge & sends it away. */
function watchEdge() {
    if (now.mode !== 'page' || view.isGrid || now.isScrubbing) {
        return;
    }
    const isAtEdge = mouse.y > view.h - FEEL.dockEdgePx;
    if (isAtEdge || (now.isDockUp && isOnDock(30))) {
        clearTimeout(dockTimer);
        dockTimer = 0;
        if (!now.isDockUp) {
            now.isDockUp = true;
            aim();
        }
    } else {
        dropDock(FEEL.dockLeaveS);
    }
}

/** @param {number} waitS - dock goes away after this long; s */
function dropDock(waitS) {
    if (now.isDockUp && !dockTimer && !now.focus) {
        dockTimer = setTimeout(() => {
            dockTimer = 0;
            now.isDockUp = false;
            aim();
        }, waitS * 1000);
    }
}

addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') {
        return;
    }
    const {clientX: x, clientY: y} = event;
    mouse.x = x;
    mouse.y = y;
    mouse.isIn = true;
    if (Math.hypot(x - mouse.restX, y - mouse.restY) > 6) {
        mouse.isArmed = true;
        dropFocus();
    }
    watchEdge();
    watchHover();
    callScrubber();
    wake();
}, {passive: true});

root.addEventListener('pointerleave', () => {
    // left through the bottom: that asks for the dock, too
    if (now.mode === 'page' && mouse.y > view.h - 90 && !now.isDockUp) {
        now.isDockUp = true;
        aim();
    }
    mouse.isIn = false;
    watchHover();
    dropDock(1);
    wake();
});

addEventListener('pointerdown', (event) => {
    now.pressed = event.button === 0 ? hit(event.clientX, event.clientY) : null;
    if (now.pressed) {
        hover.sinceMs = 0;
        now.pressed.link.classList.add('down');
    }
    const link = event.target.closest('.app');
    if (link && view.isGrid) {
        readyWindow(findApp(link));
    }
});

for (const type of ['pointerup', 'pointercancel']) {
    addEventListener(type, (event) => {
        if (now.pressed) {
            now.pressed.link.classList.remove('down');
        }
        if (now.pressed !== hit(event.clientX, event.clientY)) {
            now.pressed = null;
        }
        if (now.touched) {
            // the click, if there is one, comes right after
            setTimeout(() => {
                now.touched = null;
                wake();
            }, 100);
        }
    });
}

document.addEventListener('click', (event) => {
    const link = event.target.closest('.app');
    const app = link ? findApp(link) : now.pressed;
    now.pressed = null;
    if (app) {
        event.preventDefault();
        if (event.metaKey || event.ctrlKey) {
            window.open(app.link.href);
        } else {
            openPage(app);
        }
        return;
    }
    const front = now.app;
    if (!front || event.target.closest('.sound, .scrub, a, button')) {
        return;
    }
    if (now.mode === 'preview') {
        openPage(front);
    } else if (front.film && event.target.closest('.stage')) {
        front.film.halt(!front.film.isHalted);
    }
});

addEventListener('wheel', (event) => {
    if (now.mode === 'preview' && event.deltaY > 4) {
        openPage(now.app);
    }
}, {passive: true});

for (const app of apps) {
    app.scroll.addEventListener('scroll', () => {
        if (app === now.app) {
            shadeExit();
            playFilms();
        }
    }, {passive: true});
}

exit.addEventListener('click', () => goHome());

for (const type of ['click', 'keydown']) {
    addEventListener(type, allowSound, true);
}

// keyboard  ##################################################################

// Safari puts its ring on whatever a script gives the focus, eg on the icon of
// an app that was closed with a tap: rings only once a key was used
addEventListener('keydown', () => root.classList.add('keys'), true);
addEventListener('pointerdown', () => root.classList.remove('keys'), true);

addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        goHome();
        return;
    }
    const app = findApp(document.activeElement);
    const rowLen = view.isGrid ? 3 : 1;
    const step = {
        ArrowLeft: -1, ArrowRight: 1, ArrowUp: -rowLen, ArrowDown: rowLen,
    }[event.key];
    if (app && step) {
        event.preventDefault();
        const next = apps[apps.indexOf(app) + step];
        if (next) {
            next.link.focus();
        }
    }
});

dock.addEventListener('focusin', (event) => {
    if (hasRing(event.target)) {
        now.focus = findApp(event.target);
        if (now.mode === 'page') {
            now.isDockUp = true;
        }
        aim();
    }
});

dock.addEventListener('focusout', () => {
    now.focus = null;
    dropDock(FEEL.dockLeaveS);
    wake();
});

// glass  #####################################################################

/** Picture that says how far each point of the glass bends the light. */
const lensMap = {image: null, w: 0, h: 0};

/** Bends the edge of the dock like real glass. Chrome & Edge only. */
function makeLens() {
    if (view.isGrid || !window.chrome
        || !CSS.supports('backdrop-filter', 'url(#bend)')) {
        return;
    }
    if (!lensMap.image) {
        const holder = document.createElement('div');
        holder.innerHTML = '<svg width="0" height="0" aria-hidden="true">'
            + '<filter id="bend" x="0" y="0" width="1" height="1"'
            + ' color-interpolation-filters="sRGB">'
            + '<feImage x="0" y="0" preserveAspectRatio="none" result="map"/>'
            + '<feDisplacementMap in="SourceGraphic" in2="map"'
            + ' xChannelSelector="R" yChannelSelector="G"/></filter></svg>';
        holder.className = 'hush';
        document.body.append(holder);
        lensMap.image = find('feImage', holder);
        lensMap.bend = find('feDisplacementMap', holder);
        glass.classList.add('lens');
    }
    const base = 64;
    const reach = (apps.length - 1) / 2 * DOCK.pitch + DOCK.end;
    const w = Math.round(reach * 2 * base);
    const h = Math.round(DOCK.height * base);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const pen = canvas.getContext('2d');
    const map = pen.createImageData(w, h);
    const round = DOCK.round * base;
    const rim = 0.3 * base;
    for (let i = 0; i < w * h; i++) {
        const x = i % w + 0.5 - w / 2;
        const y = Math.floor(i / w) + 0.5 - h / 2;
        const inX = Math.abs(x) - (w / 2 - round);
        const inY = Math.abs(y) - (h / 2 - round);
        let outX = inX > inY ? 1 : 0;
        let outY = 1 - outX;
        let deep = round - Math.max(inX, inY);
        if (inX > 0 && inY > 0) {
            const len = Math.hypot(inX, inY);
            outX = inX / len;
            outY = inY / len;
            deep = round - len;
        }
        const near = 1 - clamp(deep / rim, 0, 1);
        const turn = 1 - Math.sqrt(1 - near * near);
        map.data[i * 4] = 128 + 127 * turn * outX * Math.sign(x);
        map.data[i * 4 + 1] = 128 + 127 * turn * outY * Math.sign(y);
        map.data[i * 4 + 2] = 128;
        map.data[i * 4 + 3] = 255;
    }
    pen.putImageData(map, 0, 0);
    lensMap.image.setAttribute('href', canvas.toDataURL());
}

/** Fits the map to the glass. */
function drawLens(base) {
    const w = Math.round(panel.w);
    const h = Math.round(panel.h);
    if (lensMap.image && (w !== lensMap.w || h !== lensMap.h)) {
        lensMap.w = w;
        lensMap.h = h;
        lensMap.image.setAttribute('width', w);
        lensMap.image.setAttribute('height', h);
        lensMap.bend.setAttribute('scale', -base * 0.9);
    }
}

// first visit  ###############################################################

/** Writes the name, stroke by stroke. */
function writeName() {
    const strokes = [...nameBox.querySelectorAll('path')];
    const lengths = strokes.map((stroke) => stroke.getTotalLength());
    const all = lengths.reduce((sum, length) => sum + length, 0);
    let startMs = FEEL.writeWaitS * 1000;
    const runs = strokes.map((stroke, i) => {
        const tookMs = FEEL.writeS * 1000 * lengths[i] / all;
        const run = stroke.animate(
            [{opacity: 1, strokeDashoffset: 1.02},
                {opacity: 1, strokeDashoffset: 0}],
            {
                delay: startMs,
                duration: tookMs,
                easing: 'cubic-bezier(.45,.05,.4,1)',
                fill: 'forwards',
            });
        startMs += tookMs + FEEL.writeLiftS * 1000;
        return run.finished;
    });
    Promise.all(runs).then(() => nameBox.classList.add('done'));
}

/** Deals the cards of the table that stands in for a film. */
function dealCards() {
    const deal = document.createElement('div');
    deal.className = 'deal';
    const columns = [
        [0, 9, 14, 5, 12], [8, 3, 11, 15, 1], [14, 4, 10, 2, 13],
        [6, 15, 0, 8, 11], [12, 7, 14, 4, 9], [2, 13, 15, 3, 10],
        [5, 11, 1, 14, 6], [15, 8, 7, 12, 0], [10, 4, 13, 2, 14],
    ];
    for (const cards of columns) {
        const column = document.createElement('div');
        for (const card of [...cards, ...cards]) {
            const face = document.createElement('i');
            face.className = 'card';
            face.style.setProperty('--n', card);
            column.append(face);
        }
        deal.append(column);
    }
    find('.table').append(deal);
}

/** Fills in the address & copies it on a click. */
function setUpMail() {
    const button = find('#mail');
    const text = find('span', button);
    const mail = `${text.dataset.a}@${text.dataset.b}`;
    let timer = 0;
    text.textContent = mail;
    button.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(mail);
        } catch (error) {
            location.href = `mailto:${mail}`;
            return;
        }
        text.textContent = 'Copied';
        find('#said').textContent = 'Email address copied';
        clearTimeout(timer);
        timer = setTimeout(() => {
            text.textContent = mail;
            find('#said').textContent = '';
        }, 1600);
    });
}

/** Fetches the first films before anyone asks, if the line can take it. */
function fetchAhead() {
    const {connection} = navigator;
    if (view.isGrid || (connection && connection.saveData)) {
        return;
    }
    apps.map(({film}) => film)
        .filter((film) => film && film.stage.dataset.poster)
        .forEach((film, i) => film.load(i === 0 ? 'auto' : 'metadata'));
}

/** Unpacks the first picture of each window, so that it opens evenly. */
async function decodeAhead() {
    for (const picture of document.querySelectorAll('.film > img, .photo')) {
        await picture.decode().catch(() => {});
    }
}

/** Lets the wallpaper come into focus once it is there. */
function showWall() {
    const show = () => {
        dawn.target = 1;
        wake();
    };
    const pictures = ['wall', 'wall-soft'].map((name) => {
        const picture = new Image();
        picture.src = `images/${name}.jpg`;
        return picture.decode();
    });
    Promise.all(pictures).then(show, show);
}

/** Starts the page. */
function start() {
    root.classList.toggle('safari', isSafari);
    dealCards();
    setUpMail();
    measure();
    showWall();
    addEventListener('resize', measure);
    // a phone's browser shows & hides its bars without a word
    new ResizeObserver(watchSize).observe(home);
    addEventListener('popstate', route);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            disarm();
        }
        counter.sync();
        playFilms();
    });

    const first = apps.find(({id}) => `#${id}` === location.hash);
    if (first || isCalm) {
        nameBox.classList.add('done');
        rise.jump(1);
    } else {
        writeName();
        setTimeout(() => {
            rise.target = 1;
            wake();
        }, 300);
    }
    if (first) {
        bring(first);
        first.grow.jump(1);
        openPage(first, false);
        for (const spring of springs) {
            spring.jump(spring.target);
        }
    }
    setTimeout(() => {
        fetchAhead();
        decodeAhead();
    }, 1200);
}

start();
