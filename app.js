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

    // Trunk is the actual walking obstacle; a jump clearing ~1.5 units hops over it
    destructibles.push({ mesh: treeGroup, type: 'tree', hp: 2, radius: 2, hoppable: true, hopClearHeight: 1.5 });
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

    // Only smaller rocks can be jumped over; the big boulders are too tall and always block movement
    const isSmallRock = scale < 5;
    destructibles.push({
        mesh: rock,
        type: 'rock',
        hp: 2,
        radius: scale,
        hoppable: isSmallRock,
        hopClearHeight: isSmallRock ? Math.min(rock.scale.y * 0.6, 4) : Infinity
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
    let oldPos = new THREE.Vector3(0, 1, 0); 
    if (playerMesh) {
        oldPos = playerMesh.position.clone();
        scene.remove(playerMesh);
        if (auraMesh) { scene.remove(auraMesh); auraMesh = null; }
    }

    const geometry = new THREE.CylinderGeometry(0.5, 0.5, 2, 16); 
    const material = new THREE.MeshStandardMaterial({ color: characters[index].color, transparent: true, opacity: 1 });
    playerMesh = new THREE.Mesh(geometry, material);
    
    playerMesh.position.copy(oldPos);
    playerMesh.castShadow = true;
    scene.add(playerMesh);
    activeCharIndex = index;
    isEnhanced = false;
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

const GROUND_Y = 1;          // Resting height for the player cylinder
const GRAVITY = -0.02;
const JUMP_FORCE = 0.42;
const PLAYER_RADIUS = 0.6;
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
    if (isJumping) return;           // No jumping again until landed
    if (mana < JUMP_COST - 0.001) return; // Not enough mana to jump
    mana -= JUMP_COST;
    updateManaUI();
    velocityY = JUMP_FORCE;
    isJumping = true;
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
            if (obj.hoppable && heightAboveGround >= obj.hopClearHeight - 0.1) continue;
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
        if (dist < obj.radius) {
            const topY = GROUND_Y + obj.hopClearHeight;
            if (topY > groundY) groundY = topY;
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
    if (!triggerCooldown(1)) return;

    const aimDir = getAimDirection();
    // Rotate character instantly toward aiming target
    playerMesh.rotation.y = Math.atan2(aimDir.x, aimDir.z);

    const charColor = characters[activeCharIndex].color;
    const mult = isEnhanced ? 2 : 1;
    
    const geo = new THREE.IcosahedronGeometry(0.5 * mult, 0);
    const mat = new THREE.MeshBasicMaterial({ color: charColor, wireframe: true });
    const projectile = new THREE.Mesh(geo, mat);
    
    projectile.position.copy(playerMesh.position);
    projectile.position.y += 1;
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
    if (!triggerCooldown(2)) return;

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
    if (!triggerCooldown(3)) return;

    const char = characters[activeCharIndex];
    const zPos = playerMesh.position.z;
    
    if (char.element === 'Water' && zPos > -30 && zPos < -10) {
        playerMesh.material.opacity = 0.2; // Stealth
        const mult = isEnhanced ? 2 : 1; 
        setTimeout(() => { playerMesh.material.opacity = 1; }, 3000 * mult);
    } else {
        const aimDir = getAimDirection();
        const dashDistance = isEnhanced ? 8 : 4;
        playerMesh.position.x += aimDir.x * dashDistance;
        playerMesh.position.z += aimDir.z * dashDistance;
    }
}

// Skill 4: ULTIMATE ENHANCE
function fireEnhance() {
    if (!triggerCooldown(4)) return;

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
    btn.addEventListener('pointerdown', (e) => loadCharacter(parseInt(e.target.getAttribute('data-char'))));
});

document.getElementById('btn-skill1').addEventListener('pointerdown', fireStun);
document.getElementById('btn-skill2').addEventListener('pointerdown', fireAoE);
document.getElementById('btn-skill3').addEventListener('pointerdown', fireUnique);
document.getElementById('btn-skill4').addEventListener('pointerdown', fireEnhance);
jumpBtn.addEventListener('pointerdown', tryJump);

// --- 7. GAME LOOP ---
const speed = 0.25;
const camDistance = 15;
const BASE_FOG_DENSITY = 0.015;
const MAX_JUMP_HEIGHT = (JUMP_FORCE * JUMP_FORCE) / (2 * Math.abs(GRAVITY)); // theoretical apex above GROUND_Y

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
    const targetCamY = playerMesh.position.y + Math.sin(cameraAngleV) * dynamicCamDistance;
    
    camera.position.lerp(new THREE.Vector3(targetCamX, targetCamY, targetCamZ), 0.1);
    camera.lookAt(playerMesh.position);

    renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();