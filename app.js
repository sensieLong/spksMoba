// --- 1. SETUP THREE.JS SCENE ---
const container = document.getElementById('game-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87CEEB); 
scene.fog = new THREE.FogExp2(0x87CEEB, 0.015);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.outputEncoding = THREE.sRGBEncoding; 
container.appendChild(renderer.domElement);

const clock = new THREE.Clock();

const GROUND_Y = 0;           // Feet resting height on flat ground (character's local origin is at its feet)
const GRAVITY = -0.02;
const JUMP_FORCE = 0.42;
const PLAYER_RADIUS = 0.6;
const MAX_JUMP_HEIGHT = (JUMP_FORCE * JUMP_FORCE) / (2 * Math.abs(GRAVITY)); // theoretical apex above GROUND_Y

const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(50, 100, 50);
dirLight.castShadow = true;
dirLight.shadow.camera.left = -100;
dirLight.shadow.camera.right = 100;
dirLight.shadow.camera.top = 100;
dirLight.shadow.camera.bottom = -100;
scene.add(dirLight);

// --- 2. MAP & DESTRUCTIBLE OBJECT SYSTEM ---
const worldSize = 250;
const planeGeometry = new THREE.PlaneGeometry(worldSize, worldSize);
const planeMaterial = new THREE.MeshStandardMaterial({ color: 0x4CAF50, roughness: 0.8 });
const plane = new THREE.Mesh(planeGeometry, planeMaterial);
plane.rotation.x = -Math.PI / 2;
plane.receiveShadow = true;
scene.add(plane);

const riverGeometry = new THREE.PlaneGeometry(worldSize, 20);
const riverMaterial = new THREE.MeshStandardMaterial({ color: 0x3498db, transparent: true, opacity: 0.8 });
const river = new THREE.Mesh(riverGeometry, riverMaterial);
river.rotation.x = -Math.PI / 2;
river.position.y = 0.1; 
river.position.z = -20;
scene.add(river);

// Destructible Objects List (Rocks and Trees)
const destructibles = [];

function spawnTree(x, z) {
    const treeGroup = new THREE.Group();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5D4037 });
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.8, 3, 8), trunkMat);
    trunk.position.y = 1.5;
    trunk.castShadow = true;
    treeGroup.add(trunk);
    
    const leavesMat = new THREE.MeshStandardMaterial({ color: 0x2E7D32 });
    const leaves = new THREE.Mesh(new THREE.ConeGeometry(3, 6, 8), leavesMat);
    leaves.position.y = 5;
    leaves.castShadow = true;
    treeGroup.add(leaves);
    
    treeGroup.position.set(x, 0, z);
    scene.add(treeGroup);

    // Trunk is the actual walking obstacle; topY (3, the exact trunk top) is used both to decide
    // when a jump has cleared it AND where a landing player's feet come to rest
    destructibles.push({ mesh: treeGroup, type: 'tree', hp: 2, radius: 2, hoppable: true, topY: 3 });
}

function spawnRock(x, z, scale) {
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x7F8C8D, roughness: 0.9 });
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), rockMat);
    rock.scale.set(scale, scale + (Math.random() * scale), scale);
    rock.position.set(x, rock.scale.y * 0.4, z);
    rock.rotation.set(Math.random(), Math.random(), Math.random());
    rock.castShadow = true;
    rock.receiveShadow = true;
    scene.add(rock);

    // Exact world-space top of the rock (rotation/scale are randomized per rock, so this can't
    // be approximated - a bounding box gives the real surface height for landing feet on)
    rock.updateMatrixWorld(true);
    const rockTopY = new THREE.Box3().setFromObject(rock).max.y;

    // A rock is only hoppable if a jump can actually reach its top - using the SAME height (topY)
    // for both "am I high enough to pass over it" and "where do my feet land" keeps these in sync,
    // so there's no more snapping/floating when landing.
    const hoppable = rockTopY <= MAX_JUMP_HEIGHT - 0.3;

    destructibles.push({
        mesh: rock,
        type: 'rock',
        hp: 2,
        radius: scale,
        hoppable: hoppable,
        topY: rockTopY
    });
}

// Generate world objects
for (let i = 0; i < 60; i++) {
    const randX = (Math.random() - 0.5) * (worldSize - 20);
    const randZ = (Math.random() - 0.5) * (worldSize - 20);
    if (Math.abs(randX) < 10 && Math.abs(randZ) < 10) continue;
    if (randZ > -30 && randZ < -10) continue; 
    const chance = Math.random();
    if (chance > 0.4) spawnTree(randX, randZ);
    else if (chance > 0.1) spawnRock(randX, randZ, Math.random() * 3 + 1);
    else spawnRock(randX, randZ, Math.random() * 15 + 10);
}

// Function to damage/destroy rocks and trees
function damageDestructible(obj, damage = 1) {
    obj.hp -= damage;
    playImpactSound();
    if (obj.hp === 1) {
        // Hit 1: Crack visual (Darken color + slight tilt)
        obj.mesh.rotation.x += 0.2;
        obj.mesh.traverse((child) => {
            if (child.isMesh && child.material) {
                child.material.color.setHex(0x333333); // Dark cracked look
            }
        });
    } else if (obj.hp <= 0) {
        // Hit 2: Break & Scatter debris
        spawnDebris(obj.mesh.position, obj.type);
        scene.remove(obj.mesh);
        const index = destructibles.indexOf(obj);
        if (index > -1) destructibles.splice(index, 1);
    }
}

// Function to scatter floor residue when destroyed
function spawnDebris(pos, type) {
    const pieceCount = 8;
    for (let i = 0; i < pieceCount; i++) {
        const geo = type === 'rock' 
            ? new THREE.DodecahedronGeometry(0.3 + Math.random() * 0.3)
            : new THREE.BoxGeometry(0.2, 0.2, 0.6);
        const mat = new THREE.MeshStandardMaterial({ 
            color: type === 'rock' ? 0x555555 : 0x5D4037 
        });
        const debris = new THREE.Mesh(geo, mat);
        
        // Scatter around destruction point
        const offsetX = (Math.random() - 0.5) * 3;
        const offsetZ = (Math.random() - 0.5) * 3;
        debris.position.set(pos.x + offsetX, 0.1, pos.z + offsetZ);
        debris.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
        scene.add(debris);
    }
}

// --- 3. CHARACTERS & COOLDOWN SYSTEM ---
const characters = [
    { name: 'Bulakdat', color: 0xff3333, element: 'Fire' },
    { name: 'Coring', color: 0x3366ff, element: 'Water' },
    { name: 'Kolungo', color: 0x8B4513, element: 'Earth' },
    { name: 'Tipaklong', color: 0xeeeeee, element: 'Air' }
];

let activeCharIndex = 0;
let playerMesh; 
let isEnhanced = false;
let auraMesh = null;
let walkCycle = 0;
let lastStepPhase = 0; // used to fire one footstep sound per stride, not every frame
let gestureState = null; // { type, startTime, duration } - drives skill hand-gesture animations

// Starts a timed arm-gesture animation (throw, aoe, dash, stealth, power) that animate() plays out
function startGesture(type, duration) {
    gestureState = { type, startTime: clock.elapsedTime, duration };
}

// Builds a simple low-poly humanoid: legs/arms hang from shoulder/hip pivots so they can be
// rotated for walking and skill gestures. The whole group's local origin is at the feet.
function buildCharacterModel(character) {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: character.color, transparent: true, opacity: 1 });
    const headMat = new THREE.MeshStandardMaterial({ color: character.color, transparent: true, opacity: 1 });

    const HIP_Y = 0.9;

    function buildLimbPivot(x, y, length, topRadius, bottomRadius, hangDown) {
        const pivot = new THREE.Group();
        pivot.position.set(x, y, 0);
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(topRadius, bottomRadius, length, 8), bodyMat);
        mesh.position.y = hangDown ? -length / 2 : length / 2;
        mesh.castShadow = true;
        pivot.add(mesh);
        group.add(pivot);
        return pivot;
    }

    const leftLegPivot = buildLimbPivot(-0.2, HIP_Y, 0.9, 0.13, 0.16, true);
    const rightLegPivot = buildLimbPivot(0.2, HIP_Y, 0.9, 0.13, 0.16, true);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.65, 0.32), bodyMat);
    torso.position.y = HIP_Y + 0.325;
    torso.castShadow = true;
    group.add(torso);

    const SHOULDER_Y = torso.position.y + 0.28;
    const leftArmPivot = buildLimbPivot(-0.35, SHOULDER_Y, 0.6, 0.09, 0.11, true);
    const rightArmPivot = buildLimbPivot(0.35, SHOULDER_Y, 0.6, 0.09, 0.11, true);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), headMat);
    head.position.y = torso.position.y + 0.325 + 0.24;
    head.castShadow = true;
    group.add(head);

    // Simple eyes so the character reads as facing a direction
    const eyeGeo = new THREE.SphereGeometry(0.035, 6, 6);
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 });
    const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    leftEye.position.set(-0.09, head.position.y + 0.02, 0.21);
    const rightEye = leftEye.clone();
    rightEye.position.x = 0.09;
    group.add(leftEye, rightEye);

    // Small glowing elemental core on the chest for character flavor
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshBasicMaterial({ color: character.color }));
    core.position.set(0, torso.position.y, 0.17);
    group.add(core);

    group.userData = { bodyMat, headMat, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot };
    return group;
}

// Fades the whole character model in/out (used by the Water stealth skill) since the model is
// now a multi-part group rather than a single mesh with one material.
function setPlayerOpacity(value) {
    playerMesh.traverse((child) => {
        if (child.isMesh && child.material) {
            child.material.transparent = true;
            child.material.opacity = value;
        }
    });
}

// --- AUDIO SYSTEM (procedurally synthesized - no external sound files needed) ---
let audioCtx = null;
function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume(); // browsers require a user gesture first
}
// Unlock audio on the very first tap/click anywhere, since browsers block autoplay until then
window.addEventListener('pointerdown', ensureAudio, { once: true });

// A short tone with a pitch sweep and an exponential decay envelope
function playTone({ freq, freqEnd = null, duration = 0.2, type = 'sine', volume = 0.25 }) {
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, audioCtx.currentTime + duration);
    gain.gain.setValueAtTime(volume, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
}

// A burst of filtered noise - used for percussive/impact-style sounds
function playNoise({ duration = 0.2, volume = 0.25, filterFreq = 1000, filterType = 'lowpass' }) {
    if (!audioCtx) return;
    const bufferSize = Math.max(1, Math.floor(audioCtx.sampleRate * duration));
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    const noise = audioCtx.createBufferSource();
    noise.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterFreq;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(volume, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    noise.start();
}

function playJumpSound() {
    playTone({ freq: 260, freqEnd: 620, duration: 0.22, type: 'sine', volume: 0.2 });
}
function playThrowSound() { // Skill 1: Stun
    playTone({ freq: 700, freqEnd: 180, duration: 0.15, type: 'triangle', volume: 0.22 });
    playNoise({ duration: 0.08, volume: 0.1, filterFreq: 2500, filterType: 'highpass' });
}
function playAoeSound() { // Skill 2: AoE Blast
    playTone({ freq: 120, freqEnd: 60, duration: 0.4, type: 'sawtooth', volume: 0.22 });
    playNoise({ duration: 0.3, volume: 0.2, filterFreq: 500 });
}
function playDashSound() { // Skill 3: Dash
    playTone({ freq: 900, freqEnd: 1400, duration: 0.18, type: 'sine', volume: 0.15 });
}
function playStealthSound() { // Skill 3: Water stealth variant
    playTone({ freq: 500, freqEnd: 200, duration: 0.5, type: 'sine', volume: 0.12 });
}
function playUltimateSound() { // Skill 4: Enhance
    playTone({ freq: 200, freqEnd: 800, duration: 0.6, type: 'sawtooth', volume: 0.2 });
    playTone({ freq: 400, freqEnd: 900, duration: 0.6, type: 'sine', volume: 0.15 });
}
function playImpactSound() { // Hitting a rock/tree
    playNoise({ duration: 0.15, volume: 0.3, filterFreq: 800 });
    playTone({ freq: 150, freqEnd: 80, duration: 0.12, type: 'square', volume: 0.15 });
}
function playFootstepSound() {
    playNoise({ duration: 0.07, volume: 0.08, filterFreq: 300 });
}

// Cooldown Management
const cooldowns = {
    1: { duration: 3, active: false },
    2: { duration: 5, active: false },
    3: { duration: 6, active: false },
    4: { duration: 12, active: false }
};

function triggerCooldown(skillNum) {
    const cd = cooldowns[skillNum];
    if (cd.active) return false;

    cd.active = true;
    let timeLeft = cd.duration;
    const overlay = document.getElementById(`cd-${skillNum}`);
    overlay.style.display = 'flex';
    overlay.innerText = timeLeft;

    const timer = setInterval(() => {
        timeLeft--;
        if (timeLeft > 0) {
            overlay.innerText = timeLeft;
        } else {
            clearInterval(timer);
            overlay.style.display = 'none';
            cd.active = false;
        }
    }, 1000);

    return true;
}

function loadCharacter(index) {
    let oldPos = new THREE.Vector3(0, 0, 0);
    if (playerMesh) {
        oldPos = playerMesh.position.clone();
        scene.remove(playerMesh);
        if (auraMesh) { scene.remove(auraMesh); auraMesh = null; }
    }

    playerMesh = buildCharacterModel(characters[index]);
    playerMesh.position.copy(oldPos);
    scene.add(playerMesh);
    activeCharIndex = index;
    isEnhanced = false;
    gestureState = null;
    document.getElementById('btn-skill4').classList.remove('enhanced');
    
    document.querySelectorAll('.char-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelector(`.char-btn[data-char="${index}"]`).classList.add('active');
}
loadCharacter(0);

// --- 3.5 JUMP & MANA SYSTEM ---
const MAX_MANA = 100;
const JUMP_COST = MAX_MANA / 4;               // Every jump consumes 1/4 of full mana
const MANA_REGEN_PER_SEC = (MAX_MANA / 4) / 30; // Restores 1/4 of full mana every 30 seconds
let mana = MAX_MANA;
let velocityY = 0;
let isJumping = false;

const manaFillEl = document.getElementById('mana-fill');
const jumpBtn = document.getElementById('btn-jump');

function updateManaUI() {
    const pct = Math.max(0, Math.min(100, (mana / MAX_MANA) * 100));
    manaFillEl.style.height = pct + '%';
    jumpBtn.classList.toggle('no-mana', mana < JUMP_COST - 0.001);
}
updateManaUI();

function tryJump() {
    if (editMode) return;
    if (isJumping) return;           // No jumping again until landed
    if (mana < JUMP_COST - 0.001) return; // Not enough mana to jump
    mana -= JUMP_COST;
    updateManaUI();
    velocityY = JUMP_FORCE;
    isJumping = true;
    playJumpSound();
}

// Resolves player collision against rocks/trees by pushing the player back out to the
// obstacle's boundary - this can't be slid through at an angle the way axis-blocking could,
// which is what let players clip through large boulders.
// Obstacles marked hoppable are ignored once the player has jumped/landed high enough to clear them.
function resolveObstacleCollision(x, z) {
    const heightAboveGround = playerMesh.position.y - GROUND_Y;
    for (const obj of destructibles) {
        const combinedRadius = obj.radius + PLAYER_RADIUS;
        const dx = x - obj.mesh.position.x;
        const dz = z - obj.mesh.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < combinedRadius) {
            // Small tolerance so standing exactly on top of a cleared obstacle doesn't
            // immediately get re-blocked (the bug that trapped players after landing)
            if (obj.hoppable && heightAboveGround >= obj.topY - 0.1) continue;
            if (dist < 0.0001) {
                x = obj.mesh.position.x + combinedRadius;
                z = obj.mesh.position.z;
            } else {
                const pushRatio = combinedRadius / dist;
                x = obj.mesh.position.x + dx * pushRatio;
                z = obj.mesh.position.z + dz * pushRatio;
            }
        }
    }
    return { x, z };
}

// Returns the height the player should be standing at, given their (x,z) position.
// If they're over a hoppable rock/tree's footprint, that obstacle's top surface becomes
// the "floor" - this is what lets a jump land the player ON TOP of it instead of inside it.
function getGroundHeightAt(x, z) {
    let groundY = GROUND_Y;
    for (const obj of destructibles) {
        if (!obj.hoppable) continue;
        const dx = x - obj.mesh.position.x;
        const dz = z - obj.mesh.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < obj.radius && obj.topY > groundY) {
            groundY = obj.topY;
        }
    }
    return groundY;
}

// Helper function to get Camera's Aim Direction vector
function getAimDirection() {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    dir.y = 0; // Flat horizontal plane
    dir.normalize();
    return dir;
}

// --- 4. VISUAL EFFECTS & SKILL LOGIC ---
const visualEffects = [];

// Skill 1: STUN THROW (Aims precisely at camera view)
function fireStun() {
    if (editMode) return;
    if (!triggerCooldown(1)) return;

    const aimDir = getAimDirection();
    // Rotate character instantly toward aiming target
    playerMesh.rotation.y = Math.atan2(aimDir.x, aimDir.z);
    startGesture('throw', 0.4);
    playThrowSound();

    const charColor = characters[activeCharIndex].color;
    const mult = isEnhanced ? 2 : 1;
    
    const geo = new THREE.IcosahedronGeometry(0.5 * mult, 0);
    const mat = new THREE.MeshBasicMaterial({ color: charColor, wireframe: true });
    const projectile = new THREE.Mesh(geo, mat);
    
    projectile.position.copy(playerMesh.position);
    projectile.position.y += 1.3;
    scene.add(projectile);

    const speed = 0.6;
    const dx = aimDir.x * speed;
    const dz = aimDir.z * speed;

    visualEffects.push({
        mesh: projectile,
        life: 0,
        maxLife: 40,
        update: function() {
            this.life++;
            if (this.life < 30) {
                this.mesh.position.x += dx;
                this.mesh.position.z += dz;
                this.mesh.rotation.x += 0.2;
                
                // Check Collision with Destructibles
                for (let obj of destructibles) {
                    if (this.mesh.position.distanceTo(obj.mesh.position) < obj.radius + 1) {
                        damageDestructible(obj, mult);
                        this.life = 30; // Force hit pop state
                        break;
                    }
                }
            } else {
                this.mesh.scale.multiplyScalar(1.1);
                this.mesh.material.opacity -= 0.1;
                this.mesh.material.transparent = true;
            }
            return this.life >= this.maxLife;
        }
    });
}

// Skill 2: AoE BLAST
function fireAoE() {
    if (editMode) return;
    if (!triggerCooldown(2)) return;
    startGesture('aoe', 0.5);
    playAoeSound();

    const charColor = characters[activeCharIndex].color;
    const mult = isEnhanced ? 2 : 1;

    const geo = new THREE.TorusGeometry(1, 0.2, 16, 32);
    const mat = new THREE.MeshBasicMaterial({ color: charColor, transparent: true, opacity: 1 });
    const ring = new THREE.Mesh(geo, mat);
    
    ring.position.copy(playerMesh.position);
    ring.position.y = 0.5;
    ring.rotation.x = -Math.PI / 2;
    scene.add(ring);

    const hitSet = new Set();

    visualEffects.push({
        mesh: ring,
        life: 0,
        maxLife: 30,
        update: function() {
            this.life++;
            this.mesh.scale.x += 0.3 * mult;
            this.mesh.scale.y += 0.3 * mult;
            this.mesh.material.opacity -= 0.03;

            // Damage nearby rocks/trees inside expanding AoE
            const currentRadius = this.mesh.scale.x * 1.2;
            for (let obj of destructibles) {
                if (!hitSet.has(obj) && ring.position.distanceTo(obj.mesh.position) < currentRadius + obj.radius) {
                    hitSet.add(obj);
                    damageDestructible(obj, mult);
                }
            }

            return this.life >= this.maxLife;
        }
    });
}

// Skill 3: UNIQUE SKILL
function fireUnique() {
    if (editMode) return;
    if (!triggerCooldown(3)) return;

    const char = characters[activeCharIndex];
    const zPos = playerMesh.position.z;
    
    if (char.element === 'Water' && zPos > -30 && zPos < -10) {
        startGesture('stealth', 0.3);
        playStealthSound();
        setPlayerOpacity(0.2); // Stealth
        const mult = isEnhanced ? 2 : 1; 
        setTimeout(() => { setPlayerOpacity(1); }, 3000 * mult);
    } else {
        startGesture('dash', 0.35);
        playDashSound();
        const aimDir = getAimDirection();
        const dashDistance = isEnhanced ? 8 : 4;
        playerMesh.position.x += aimDir.x * dashDistance;
        playerMesh.position.z += aimDir.z * dashDistance;
    }
}

// Skill 4: ULTIMATE ENHANCE
function fireEnhance() {
    if (editMode) return;
    if (!triggerCooldown(4)) return;
    startGesture('power', 0.6);
    playUltimateSound();

    isEnhanced = true;
    document.getElementById('btn-skill4').classList.add('enhanced');
    
    if (!auraMesh) {
        const auraGeo = new THREE.CylinderGeometry(0.8, 0.8, 2.5, 16);
        const auraMat = new THREE.MeshBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.3, wireframe: true });
        auraMesh = new THREE.Mesh(auraGeo, auraMat);
        scene.add(auraMesh);
    }

    setTimeout(() => {
        isEnhanced = false;
        document.getElementById('btn-skill4').classList.remove('enhanced');
        if (auraMesh) { scene.remove(auraMesh); auraMesh = null; }
    }, 8000);
}

// --- 5. TOUCH & MOUSE CONTROLS ---
const joystickZone = document.getElementById('joystick-zone');
const joystickStick = document.getElementById('joystick-stick');
let isDraggingJoystick = false;
let moveVector = { x: 0, y: 0 };
let joystickTouchId = null;
let cameraAngleH = 0;   
let cameraAngleV = 0.5; 
let isRotatingCamera = false;
let cameraTouchId = null;
let lastTouchX = 0, lastTouchY = 0;

window.addEventListener('touchstart', (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
        let touch = e.changedTouches[i];
        const target = touch.target;
        const isUI = target.closest('#joystick-zone') || target.closest('#action-zone') || target.closest('#character-selection') || target.closest('#jump-zone');

        if (target.closest('#joystick-zone') && !isDraggingJoystick) {
            joystickTouchId = touch.identifier;
            isDraggingJoystick = true;
            updateJoystick(touch);
        } else if (!isUI && cameraTouchId === null) {
            cameraTouchId = touch.identifier;
            lastTouchX = touch.clientX;
            lastTouchY = touch.clientY;
            isRotatingCamera = true;
        }
    }
});

window.addEventListener('touchmove', (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
        let touch = e.changedTouches[i];
        if (isDraggingJoystick && touch.identifier === joystickTouchId) updateJoystick(touch);
        if (isRotatingCamera && touch.identifier === cameraTouchId) {
            let deltaX = touch.clientX - lastTouchX;
            let deltaY = touch.clientY - lastTouchY;
            cameraAngleH -= deltaX * 0.008;
            cameraAngleV += deltaY * 0.008;
            cameraAngleV = Math.max(0.1, Math.min(Math.PI / 2.2, cameraAngleV));
            lastTouchX = touch.clientX;
            lastTouchY = touch.clientY;
        }
    }
});

const handleTouchEnd = (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
        let touch = e.changedTouches[i];
        if (touch.identifier === joystickTouchId) {
            isDraggingJoystick = false;
            joystickTouchId = null;
            joystickStick.style.transform = `translate(-50%, -50%)`;
            moveVector = { x: 0, y: 0 };
        }
        if (touch.identifier === cameraTouchId) {
            isRotatingCamera = false;
            cameraTouchId = null;
        }
    }
};

window.addEventListener('touchend', handleTouchEnd);
window.addEventListener('touchcancel', handleTouchEnd);

function updateJoystick(touch) {
    if (editMode) return;
    const rect = joystickZone.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    let deltaX = touch.clientX - centerX;
    let deltaY = touch.clientY - centerY;
    const distance = Math.min(Math.sqrt(deltaX*deltaX + deltaY*deltaY), rect.width / 2);
    const angle = Math.atan2(deltaY, deltaX);
    const stickX = Math.cos(angle) * distance;
    const stickY = Math.sin(angle) * distance;
    joystickStick.style.transform = `translate(calc(-50% + ${stickX}px), calc(-50% + ${stickY}px))`;
    moveVector.x = stickX / (rect.width / 2);
    moveVector.y = stickY / (rect.width / 2);
}

// Mouse controls for testing
let isMouseDown = false;
let lastMouseX = 0, lastMouseY = 0;
window.addEventListener('mousedown', (e) => {
    const isUI = e.target.closest('#joystick-zone') || e.target.closest('#action-zone') || e.target.closest('#character-selection') || e.target.closest('#jump-zone');
    if (!isUI) { isMouseDown = true; lastMouseX = e.clientX; lastMouseY = e.clientY; }
});
window.addEventListener('mousemove', (e) => {
    if (!isMouseDown) return;
    cameraAngleH -= (e.clientX - lastMouseX) * 0.008;
    cameraAngleV += (e.clientY - lastMouseY) * 0.008;
    cameraAngleV = Math.max(0.1, Math.min(Math.PI / 2.2, cameraAngleV));
    lastMouseX = e.clientX; lastMouseY = e.clientY;
});
window.addEventListener('mouseup', () => { isMouseDown = false; });

// --- 6. LISTENERS ---
document.querySelectorAll('.char-btn').forEach(btn => {
    btn.addEventListener('pointerdown', (e) => {
        if (editMode) return;
        loadCharacter(parseInt(e.target.getAttribute('data-char')));
    });
});

document.getElementById('btn-skill1').addEventListener('pointerdown', fireStun);
document.getElementById('btn-skill2').addEventListener('pointerdown', fireAoE);
document.getElementById('btn-skill3').addEventListener('pointerdown', fireUnique);
document.getElementById('btn-skill4').addEventListener('pointerdown', fireEnhance);
jumpBtn.addEventListener('pointerdown', tryJump);

// --- 6.5 EDIT MODE (drag to reposition any control, saved across sessions) ---
let editMode = false;
const settingsBtn = document.getElementById('btn-settings');
const editDoneBtn = document.getElementById('btn-edit-done');
const editHint = document.getElementById('edit-hint');
const LAYOUT_STORAGE_KEY = 'elementalRpgUILayout';
const draggableZones = [
    document.getElementById('joystick-zone'),
    document.getElementById('jump-zone'),
    document.getElementById('action-zone'),
    document.getElementById('character-selection')
];

function makeDraggable(el) {
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    el.addEventListener('pointerdown', (e) => {
        if (!editMode) return;
        dragging = true;
        el.setPointerCapture(e.pointerId);
        const rect = el.getBoundingClientRect();
        origLeft = rect.left;
        origTop = rect.top;
        startX = e.clientX;
        startY = e.clientY;
        e.stopPropagation();
        e.preventDefault();
    });

    el.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const newLeft = Math.max(0, Math.min(window.innerWidth - el.offsetWidth, origLeft + (e.clientX - startX)));
        const newTop = Math.max(0, Math.min(window.innerHeight - el.offsetHeight, origTop + (e.clientY - startY)));
        el.style.left = newLeft + 'px';
        el.style.top = newTop + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        e.stopPropagation();
        e.preventDefault();
    });

    el.addEventListener('pointerup', () => { dragging = false; });
    el.addEventListener('pointercancel', () => { dragging = false; });
}
draggableZones.forEach(makeDraggable);

function saveLayout() {
    const layout = {};
    draggableZones.forEach(el => {
        layout[el.id] = { left: el.style.left, top: el.style.top };
    });
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
}

function loadLayout() {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!saved) return;
    try {
        const layout = JSON.parse(saved);
        draggableZones.forEach(el => {
            const pos = layout[el.id];
            if (pos && pos.left && pos.top) {
                el.style.left = pos.left;
                el.style.top = pos.top;
                el.style.right = 'auto';
                el.style.bottom = 'auto';
            }
        });
    } catch (e) {
        // Corrupt/old saved layout - ignore and keep defaults
    }
}
loadLayout();

settingsBtn.addEventListener('pointerdown', () => {
    editMode = true;
    document.body.classList.add('edit-mode');
    settingsBtn.style.display = 'none';
    editDoneBtn.style.display = 'block';
    editHint.style.display = 'block';
});

editDoneBtn.addEventListener('pointerdown', () => {
    editMode = false;
    document.body.classList.remove('edit-mode');
    editDoneBtn.style.display = 'none';
    editHint.style.display = 'none';
    settingsBtn.style.display = 'block';
    saveLayout();
});

// --- 7. GAME LOOP ---
const speed = 0.25;
const camDistance = 15;
const CHEST_HEIGHT = 1.3; // roughly shoulder height on the new humanoid model, used to frame the camera
const BASE_FOG_DENSITY = 0.015;

function animate() {
    requestAnimationFrame(animate);
    const delta = clock.getDelta();

    // Mana regeneration (continuous, equivalent to 1/4 of full mana every 30s)
    if (mana < MAX_MANA) {
        mana = Math.min(MAX_MANA, mana + MANA_REGEN_PER_SEC * delta);
        updateManaUI();
    }

    // Character Movement (blocked by rocks/trees unless jumped high enough to clear them)
    if (moveVector.x !== 0 || moveVector.y !== 0) {
        const joystickAngle = Math.atan2(moveVector.x, moveVector.y);
        const moveAngle = joystickAngle + cameraAngleH;
        const nextX = playerMesh.position.x + Math.sin(moveAngle) * speed;
        const nextZ = playerMesh.position.z + Math.cos(moveAngle) * speed;

        const resolved = resolveObstacleCollision(nextX, nextZ);
        playerMesh.position.x = resolved.x;
        playerMesh.position.z = resolved.z;
        playerMesh.rotation.y = moveAngle;
    } else {
        // Even while standing still, re-resolve in case an obstacle's clearance state changed
        // (e.g. mana ran out mid-jump) so the player is never left stuck inside geometry
        const resolved = resolveObstacleCollision(playerMesh.position.x, playerMesh.position.z);
        playerMesh.position.x = resolved.x;
        playerMesh.position.z = resolved.z;
    }

    // Jump physics (gravity arc) - lands on top of a hoppable rock/tree if the player is over its footprint
    const standingGroundY = getGroundHeightAt(playerMesh.position.x, playerMesh.position.z);
    if (isJumping) {
        velocityY += GRAVITY;
        playerMesh.position.y += velocityY;
        if (playerMesh.position.y <= standingGroundY) {
            playerMesh.position.y = standingGroundY;
            velocityY = 0;
            isJumping = false;
        }
    } else if (playerMesh.position.y > standingGroundY + 0.02) {
        // Stepped off an elevated surface (e.g. walked off a rock) - fall back down naturally
        velocityY += GRAVITY;
        playerMesh.position.y += velocityY;
        if (playerMesh.position.y <= standingGroundY) {
            playerMesh.position.y = standingGroundY;
            velocityY = 0;
        }
    } else {
        playerMesh.position.y = standingGroundY;
    }

    // --- Character body animation: walk swing, idle sway, ultimate pose, skill gestures ---
    const rig = playerMesh.userData;
    const isMoving = moveVector.x !== 0 || moveVector.y !== 0;
    walkCycle += delta * (isMoving ? 10 : 2);

    let legSwing = 0;
    let leftArmX, rightArmX;
    let leftArmZ = 0, rightArmZ = 0;

    if (isMoving) {
        legSwing = Math.sin(walkCycle) * 0.6;
        leftArmX = -Math.sin(walkCycle) * 0.5;
        rightArmX = Math.sin(walkCycle) * 0.5;

        const stepPhase = Math.floor(walkCycle / Math.PI);
        if (stepPhase !== lastStepPhase) {
            lastStepPhase = stepPhase;
            playFootstepSound();
        }
    } else {
        leftArmX = Math.sin(walkCycle) * 0.05; // subtle idle sway
        rightArmX = Math.sin(walkCycle) * 0.05;
    }

    // Ultimate: hold a raised, triumphant power pose while enhanced
    if (isEnhanced) {
        leftArmX = -2.4;
        rightArmX = -2.4;
    }

    // An active skill gesture overrides everything else while it plays out
    if (gestureState) {
        const t = clock.elapsedTime - gestureState.startTime;
        const progress = Math.min(1, t / gestureState.duration);
        const swing = Math.sin(progress * Math.PI); // eases in, then back out

        switch (gestureState.type) {
            case 'throw': // Skill 1: overhand throwing motion
                rightArmX = -swing * 2.4;
                break;
            case 'aoe': // Skill 2: both arms sweep outward and slam down
                leftArmZ = swing * 1.3;
                rightArmZ = -swing * 1.3;
                leftArmX = -swing * 0.8;
                rightArmX = -swing * 0.8;
                break;
            case 'dash': // Skill 3: arms trail back during the dash
                leftArmX = swing * 1.0;
                rightArmX = swing * 1.0;
                break;
            case 'stealth': // Skill 3 (Water variant): arms cross in, cloaking
                leftArmZ = -swing * 0.6;
                rightArmZ = swing * 0.6;
                break;
            case 'power': // Skill 4: quick thrust up into the held ultimate pose
                leftArmX = -swing * 2.4;
                rightArmX = -swing * 2.4;
                break;
        }

        if (progress >= 1) gestureState = null;
    }

    rig.leftLegPivot.rotation.x = legSwing;
    rig.rightLegPivot.rotation.x = -legSwing;
    rig.leftArmPivot.rotation.x = leftArmX;
    rig.rightArmPivot.rotation.x = rightArmX;
    rig.leftArmPivot.rotation.z = leftArmZ;
    rig.rightArmPivot.rotation.z = rightArmZ;
    
    // Aura lock to player
    if (auraMesh) {
        auraMesh.position.copy(playerMesh.position);
        auraMesh.position.y += 1;
        auraMesh.rotation.y += 0.05;
    }

    // Process active skill visual effects
    for (let i = visualEffects.length - 1; i >= 0; i--) {
        const effect = visualEffects[i];
        if (effect.update()) {
            scene.remove(effect.mesh);
            visualEffects.splice(i, 1);
        }
    }

    // Wider vision at high altitude: thin out the fog and pull the camera back
    // proportionally to jump height, simulating a broader view from up high.
    const heightAboveGround = Math.max(0, playerMesh.position.y - GROUND_Y);
    const altitudeFactor = Math.min(1, heightAboveGround / MAX_JUMP_HEIGHT);
    scene.fog.density = BASE_FOG_DENSITY - (0.009 * altitudeFactor);
    const dynamicCamDistance = camDistance + altitudeFactor * 10;

    // Camera Orbit Position calculation
    const targetCamX = playerMesh.position.x + Math.sin(cameraAngleH) * Math.cos(cameraAngleV) * dynamicCamDistance;
    const targetCamZ = playerMesh.position.z + Math.cos(cameraAngleH) * Math.cos(cameraAngleV) * dynamicCamDistance;
    const targetCamY = playerMesh.position.y + CHEST_HEIGHT + Math.sin(cameraAngleV) * dynamicCamDistance;
    
    camera.position.lerp(new THREE.Vector3(targetCamX, targetCamY, targetCamZ), 0.1);
    camera.lookAt(playerMesh.position.x, playerMesh.position.y + CHEST_HEIGHT, playerMesh.position.z);

    renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();