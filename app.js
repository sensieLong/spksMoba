// --- 1. ENGINE / SCENE / CAMERA / LIGHTS ---
if (typeof BABYLON === 'undefined') {
    throw new Error('BABYLON is not defined - CDN script did not load');
}

const canvas = document.getElementById('game-container');
const engine = new BABYLON.Engine(canvas, true, { stencil: true });
const scene = new BABYLON.Scene(engine);
scene.clearColor = new BABYLON.Color4(0.53, 0.72, 0.85, 1);
scene.fogMode = BABYLON.Scene.FOGMODE_EXP2;
scene.fogDensity = 0.012;
scene.fogColor = new BABYLON.Color3(0.53, 0.72, 0.85);

const camera = new BABYLON.UniversalCamera('cam', new BABYLON.Vector3(0, 8, -15), scene);
camera.minZ = 0.1; camera.fov = 1.0; scene.activeCamera = camera;

const hemiLight = new BABYLON.HemisphericLight('hemi', new BABYLON.Vector3(0, 1, 0), scene);
hemiLight.intensity = 0.55; hemiLight.groundColor = new BABYLON.Color3(0.25, 0.3, 0.2);
const sunLight = new BABYLON.DirectionalLight('sun', new BABYLON.Vector3(-0.5, -1, -0.4), scene);
sunLight.intensity = 0.9; sunLight.position = new BABYLON.Vector3(80, 150, 80);

const shadowGenerator = new BABYLON.ShadowGenerator(1024, sunLight);
shadowGenerator.useBlurExponentialShadowMap = true; shadowGenerator.blurKernel = 16;

function hexToColor3(hex) { return new BABYLON.Color3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255); }
function makeUnlitMaterial(name, color3, alpha = 1) { const mat = new BABYLON.StandardMaterial(name, scene); mat.emissiveColor = color3; mat.diffuseColor = color3; mat.disableLighting = true; mat.alpha = alpha; return mat; }
function makeStandardMaterial(name, color3, alpha = 1) { const mat = new BABYLON.StandardMaterial(name, scene); mat.diffuseColor = color3; mat.specularColor = new BABYLON.Color3(0.05, 0.05, 0.05); mat.alpha = alpha; return mat; }

const oldHpUi = document.getElementById('hp-bar'); if(oldHpUi) oldHpUi.style.display = 'none';
const PLAYER_GRAVITY = -72; const JUMP_FORCE = 25.2; const PLAYER_RADIUS = 0.6; // gravity in units/sec^2, jump force in units/sec (scaled by delta at use sites)
const DEBRIS_GRAVITY = -0.02; // kept frame-based on purpose - only cosmetic debris particles, unaffected by the movement fix

// --- 2. DETERMINISTIC MAP GENERATION (SEED) ---
let mapSeed = 12345;
function prng() {
    mapSeed = (mapSeed * 16807) % 2147483647;
    return (mapSeed - 1) / 2147483646;
}
// Independent seeded RNGs for spawn systems whose timing depends on separate network fetches (GLB models).
// Since those fetches can resolve in a different relative order per client/session, sharing the single
// mutating prng()/mapSeed counter across them would desync world state between players. Each of these
// gets its own isolated counter instead, so their output only depends on a fixed seed + call count -
// guaranteed identical across every client regardless of network timing.
function makeSeededRng(seed) {
    let s = seed;
    return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}
const monsterRng = makeSeededRng(918273645);
const animalRng = makeSeededRng(384756123);
const forestRng = makeSeededRng(564738291);

const worldSize = 250;
const mountainPeaks = [ { x: 75, z: 75, r: 45, h: 22 }, { x: -75, z: 75, r: 45, h: 19 }, { x: 75, z: -75, r: 45, h: 24 }, { x: -75, z: -75, r: 45, h: 20 } ];

// --- STADIUM ARENA placement (fixed spot, clear of mountains/river) ---
const STADIUM_CENTER = { x: 59, z: 0 };
const STADIUM_ENTRANCE_ANGLE = 168.8 * Math.PI / 180; // direction (from center) with the most terrain clearance at this location
const STADIUM_ARENA_RADIUS = 22;      // 2x wider: the flat plaza/walkway floor surrounding the ring
const STADIUM_TIER_COUNT = 4;         // rings of audience seating
const STADIUM_TIER_DEPTH = 6.4;       // 2x wider: radial depth of each seating tier
const STADIUM_TIER_RISE = 1.6;        // height gain per tier
const STADIUM_ENTRANCE_HALF_ANGLE = 0.35; // radians, gap in the seating/wall for the entrance
const STADIUM_OUTER_RADIUS = STADIUM_ARENA_RADIUS + 1.5 + STADIUM_TIER_COUNT * STADIUM_TIER_DEPTH + 1.5;
const STADIUM_EXCLUSION_RADIUS = STADIUM_OUTER_RADIUS + 6; // keep procedural trees/stones/bushes clear of it

// The elevated fighting ring at dead center - kept human-scale on purpose (not doubled) so combat stays balanced
const STADIUM_TILE_HALF = 13;         // half-width of the square tiled fighting platform (corner reach ~18.4, plaza radius is 22, so it stays clear of the seating tiers)
const STADIUM_TILE_GRID = 13;         // tiles per side of the checkerboard (kept at ~2 units/tile to match the previous density)
const STADIUM_TILE_HEIGHT = 1.4;      // how high the platform sits above the surrounding plaza
const STADIUM_TILE_TOP_OFFSET = STADIUM_TILE_HEIGHT + 0.15; // standing height on top of the tiles
const STADIUM_PLAZA_OFFSET = -0.05;   // standing height on the lower plaza floor (where a fall lands you)

function getTerrainHeight(x, z) {
    let h = Math.sin(x * 0.03) * Math.cos(z * 0.03) * 3;
    h += Math.sin(x * 0.07 + 10) * Math.cos(z * 0.05 + 5) * 1.4;
    for (const p of mountainPeaks) {
        const d = Math.sqrt((x - p.x) ** 2 + (z - p.z) ** 2);
        if (d < p.r) h += p.h * Math.pow(Math.cos((d / p.r) * Math.PI / 2), 2);
    }
    const riverDist = Math.abs((x - z) - 0) / Math.SQRT2;
    if (riverDist < 14) h -= Math.pow(Math.cos((riverDist / 14) * Math.PI / 2), 2) * (h > -2 ? h + 2 : 0);
    return h;
}

// --- MOBILE PERF: distance-based culling registry ---
// Nodes registered here get setEnabled(false) once they're farther than RENDER_DISTANCE from the player,
// so the GPU never has to submit draw calls for scenery way off in the distance.
let RENDER_DISTANCE = 110; // overwritten by the graphics quality setting
const cullTargets = []; // { node, x, z }
function registerCullable(node, x, z) { const entry = { node, x, z }; cullTargets.push(entry); return entry; }
function unregisterCullable(entry) { const idx = cullTargets.indexOf(entry); if (idx >= 0) cullTargets.splice(idx, 1); }
const bushPositions = []; // { x, z } for every spawned bush, used by animals to find something to graze on

const groundMesh = BABYLON.MeshBuilder.CreateGround('ground', { width: worldSize, height: worldSize, subdivisions: 110, updatable: true }, scene);
(function sculptTerrain() {
    const positions = groundMesh.getVerticesData(BABYLON.VertexBuffer.PositionKind);
    const colors = [];
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], z = positions[i + 2]; const h = getTerrainHeight(x, z); positions[i + 1] = h;
        let r, g, b;
        if (h > 15) { r = 0.88; g = 0.88; b = 0.92; } else if (h > 7) { r = 0.42; g = 0.38; b = 0.34; } else if (h < -1.5) { r = 0.35; g = 0.32; b = 0.22; }
        else { const t = Math.max(0, Math.min(1, h / 7)); r = 0.18 + t * 0.14; g = 0.5 - t * 0.08; b = 0.16; }
        colors.push(r, g, b, 1);
    }
    groundMesh.updateVerticesData(BABYLON.VertexBuffer.PositionKind, positions);
    groundMesh.setVerticesData(BABYLON.VertexBuffer.ColorKind, colors);
    const normals = []; BABYLON.VertexData.ComputeNormals(positions, groundMesh.getIndices(), normals);
    groundMesh.updateVerticesData(BABYLON.VertexBuffer.NormalKind, normals);
})();

// Ground material & land shading texture setup
const groundMat = new BABYLON.StandardMaterial('groundMat', scene);
groundMat.specularColor = new BABYLON.Color3(0, 0, 0);

const landTexture = new BABYLON.Texture("objects/landShading.png", scene);
landTexture.uScale = 15;
landTexture.vScale = 15;
groundMat.diffuseTexture = landTexture;

groundMesh.material = groundMat;
groundMesh.receiveShadows = true;

// River setup with texture and transparency
const river = BABYLON.MeshBuilder.CreateGround('river', { width: worldSize * 1.2, height: 40 }, scene); 
river.rotation.y = Math.PI / 4; 
river.position.y = -1.6;
const riverMat = new BABYLON.StandardMaterial('riverMat', scene); 
riverMat.diffuseColor = new BABYLON.Color3(1, 1, 1); // White base to let texture show properly
const waterTexture = new BABYLON.Texture("objects/water.jpg", scene);
waterTexture.uScale = 20; 
waterTexture.vScale = 6;
riverMat.diffuseTexture = waterTexture;
riverMat.alpha = 0.5; // Transparent to see character underneath
riverMat.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
river.material = riverMat;

// Extra ponds/lakes: scan the terrain for low-lying dips and flood them with water too
function spawnPonds() {
    const step = 10;
    const lowPoints = [];
    for (let gx = -worldSize / 2; gx <= worldSize / 2; gx += step) {
        for (let gz = -worldSize / 2; gz <= worldSize / 2; gz += step) {
            const h = getTerrainHeight(gx, gz);
            if (h < -1.3) lowPoints.push({ x: gx, z: gz, h }); // "low altitude" threshold
        }
    }

    // Group nearby low points into clusters so each dip gets one pond, not one disc per sample
    const used = new Array(lowPoints.length).fill(false);
    const clusters = [];
    for (let i = 0; i < lowPoints.length; i++) {
        if (used[i]) continue;
        const cluster = [lowPoints[i]]; used[i] = true;
        for (let j = i + 1; j < lowPoints.length; j++) {
            if (used[j]) continue;
            const dx = lowPoints[j].x - lowPoints[i].x; const dz = lowPoints[j].z - lowPoints[i].z;
            if (Math.sqrt(dx * dx + dz * dz) < step * 2.5) { cluster.push(lowPoints[j]); used[j] = true; }
        }
        clusters.push(cluster);
    }

    clusters.forEach((cluster, idx) => {
        if (cluster.length < 3) return; // skip tiny/noisy dips
        let sumX = 0, sumZ = 0, minH = Infinity;
        cluster.forEach(p => { sumX += p.x; sumZ += p.z; if (p.h < minH) minH = p.h; });
        const cx = sumX / cluster.length; const cz = sumZ / cluster.length;
        const spread = Math.max(6, Math.sqrt(cluster.length) * step * 0.8);

        const pond = BABYLON.MeshBuilder.CreateDisc(`pond_${idx}`, { radius: spread, tessellation: 32 }, scene);
        pond.rotation.x = Math.PI / 2;
        pond.position.set(cx, minH - 0.3, cz);
        pond.material = riverMat; // same water.jpg shading as the main river
        pond.receiveShadows = true;
        registerCullable(pond, cx, cz);
    });
}
spawnPonds();

// --- 3. ENVIRONMENT OBJECTS ---
const destructibles = []; const houses = []; const items = [];

// Trees and Leaves
const trunkMat = makeStandardMaterial('trunkMat', new BABYLON.Color3(1, 1, 1));
trunkMat.diffuseTexture = new BABYLON.Texture("objects/treeBody.jpg", scene);
const leafMat = makeStandardMaterial('leafMat', new BABYLON.Color3(0.24, 0.52, 0.24));

// Stones
const stoneMat = makeStandardMaterial('stoneMat', new BABYLON.Color3(1, 1, 1));
stoneMat.diffuseTexture = new BABYLON.Texture("objects/stone.jpg", scene);

// Bushes / grass foliage (shared leaf texture)
const bushMat = makeStandardMaterial('bushMat', new BABYLON.Color3(1, 1, 1));
bushMat.diffuseTexture = new BABYLON.Texture("objects/bushes.png", scene);
bushMat.diffuseTexture.hasAlpha = true;
bushMat.useAlphaFromDiffuseTexture = true;
bushMat.backFaceCulling = false; // visible from both sides since it's a thin leaf card
bushMat.specularColor = new BABYLON.Color3(0, 0, 0);

let treeTemplates = []; // hidden root TransformNodes for each loaded tree GLB variant
let oldTreeTemplate = null; // specifically old_tree.glb - used to force a consistently creepy look in the Magical Forest

async function loadTreeVariant(filename, extraYOffset = 0) {
    try {
        const result = await BABYLON.SceneLoader.ImportMeshAsync("", "objects/", filename, scene);
        const root = new BABYLON.TransformNode(filename + '_root', scene);
        const meshList = result.meshes.filter(m => m.getTotalVertices && m.getTotalVertices() > 0);
        result.meshes.forEach(m => { if (m.parent === null) m.parent = root; });
        if (meshList.length === 0) { root.dispose(); return null; }

        function computeWorldBounds() {
            let min = null, max = null;
            meshList.forEach(m => {
                if (m.refreshBoundingInfo) m.refreshBoundingInfo(true); // re-evaluate against actual skeleton pose, not a stale bind-pose box
                m.computeWorldMatrix(true);
                const info = m.getBoundingInfo();
                const bMin = info.boundingBox.minimumWorld, bMax = info.boundingBox.maximumWorld;
                min = min ? BABYLON.Vector3.Minimize(min, bMin) : bMin.clone();
                max = max ? BABYLON.Vector3.Maximize(max, bMax) : bMax.clone();
            });
            return { min, max };
        }
        const bounds = computeWorldBounds();
        const rawHeight = bounds.max.y - bounds.min.y;
        if (rawHeight > 0.01) {
            const targetHeight = 6; // roughly matches the old procedural tree's height
            const scaleFactor = targetHeight / rawHeight;
            result.meshes.forEach(m => { if (m.parent === root) m.scaling.scaleInPlace(scaleFactor); });
            const rescaled = computeWorldBounds();
            result.meshes.forEach(m => { if (m.parent === root) m.position.y -= rescaled.min.y; });
        }
        if (extraYOffset !== 0) {
            // Applied unconditionally (not just inside the auto-scale branch above) so it still works
            // even if the automatic bounding-box detection didn't pick up the right base for this model
            result.meshes.forEach(m => { if (m.parent === root) m.position.y -= extraYOffset; });
        }
        root.setEnabled(false);
        return root;
    } catch (e) {
        console.warn(`Could not load ${filename}, it won't be used as a tree variant.`, e);
        return null;
    }
}

function spawnTree(id, x, z, forceTemplate = null) {
    const groundY = getTerrainHeight(x, z); 
    const treeGroup = new BABYLON.TransformNode('tree_' + id, scene); 
    treeGroup.position.set(x, groundY, z);
    const scale = 0.6 + prng() * 1.4; // random size: some small, some large
    treeGroup.scaling.set(scale, scale, scale);

    const treeMeshes = [];
    const pickedTemplate = forceTemplate || (treeTemplates.length > 0 ? treeTemplates[Math.floor(prng() * treeTemplates.length)] : null);
    if (pickedTemplate) {
        const template = pickedTemplate;
        const clone = template.clone("treeClone_" + id, treeGroup); // TransformNode.clone recursively clones the whole hierarchy
        clone.setEnabled(true);
        clone.rotation.y = prng() * Math.PI * 2;
        const childMeshes = clone.getChildMeshes();
        childMeshes.forEach(m => shadowGenerator.addShadowCaster(m));
        treeMeshes.push(...(childMeshes.length > 0 ? childMeshes : [clone]));
    } else {
        const trunk = BABYLON.MeshBuilder.CreateCylinder('trunk', { height: 2.6, diameterTop: 0.5, diameterBottom: 0.75 }, scene);
        trunk.position.y = 1.3; trunk.material = trunkMat; trunk.parent = treeGroup; shadowGenerator.addShadowCaster(trunk);
        treeMeshes.push(trunk);
        const blobs = [{ x: 0, y: 3.3, z: 0, s: 1.6 }, { x: 0.7, y: 3.0, z: 0.4, s: 1.15 }, { x: -0.7, y: 3.0, z: -0.3, s: 1.2 }];
        blobs.forEach(b => { const blob = BABYLON.MeshBuilder.CreateSphere('leaf', { diameter: b.s * 2, segments: 8 }, scene); blob.position.set(b.x, b.y, b.z); blob.material = leafMat; blob.parent = treeGroup; shadowGenerator.addShadowCaster(blob); treeMeshes.push(blob); });
    }
    destructibles.push({ id, node: treeGroup, meshes: treeMeshes, hp: 2, radius: 2 * scale, hoppable: true, topY: groundY + 2.6 * scale, mat: trunkMat });
    registerCullable(treeGroup, x, z);
}

function spawnStone(id, x, z) {
    const groundY = getTerrainHeight(x, z); 
    const stoneGroup = new BABYLON.TransformNode('stone_' + id, scene); 
    stoneGroup.position.set(x, groundY, z);
    
    const meshes = [];
    const rockCount = 2 + Math.floor(prng() * 3); // 2-4 rocks clustered into one formation
    for (let i = 0; i < rockCount; i++) {
        const baseRadius = 0.5 + prng() * 0.6;
        // subdivisions:2 + flat:true gives faceted, jagged normals instead of a smooth ball
        const rock = BABYLON.MeshBuilder.CreateIcoSphere('stoneMesh', { radius: baseRadius, subdivisions: 2, flat: true }, scene);
        // non-uniform scaling breaks the perfect-sphere silhouette into a lumpy rock shape
        rock.scaling.set(0.8 + prng() * 0.5, 0.5 + prng() * 0.4, 0.8 + prng() * 0.5);
        rock.position.set((prng() - 0.5) * 1.4, baseRadius * 0.35, (prng() - 0.5) * 1.4);
        rock.rotation.set(prng() * Math.PI, prng() * Math.PI, prng() * Math.PI);
        rock.material = stoneMat;
        rock.parent = stoneGroup;
        shadowGenerator.addShadowCaster(rock);
        meshes.push(rock);
    }

    // Small grass tufts scattered around the base of the rocks
    const grassCount = 5 + Math.floor(prng() * 5);
    for (let i = 0; i < grassCount; i++) {
        const angle = prng() * Math.PI * 2;
        const dist = 1.1 + prng() * 0.9;
        const gSize = 0.4 + prng() * 0.35;
        const blade1 = BABYLON.MeshBuilder.CreatePlane('grassBlade', { size: gSize }, scene);
        blade1.material = bushMat; // bushes.png shading, shared with the bushes
        blade1.position.set(Math.cos(angle) * dist, gSize * 0.4, Math.sin(angle) * dist);
        blade1.rotation.y = prng() * Math.PI * 2;
        blade1.parent = stoneGroup;
        const blade2 = blade1.clone('grassBlade2');
        blade2.rotation.y += Math.PI / 2; // crossed quads so the tuft reads from any angle
    }

    destructibles.push({ id, node: stoneGroup, meshes: meshes, hp: 3, radius: 1.5, hoppable: true, topY: groundY + 1.3, mat: stoneMat });
    registerCullable(stoneGroup, x, z);
}

function spawnBush(x, z) {
    const groundY = getTerrainHeight(x, z);
    const bushGroup = new BABYLON.TransformNode('bush_' + x + '_' + z, scene);

    const bushScale = 0.5 + prng() * 1.7; // overall bush size: some small, some large
    const clusterCount = Math.max(3, Math.round((4 + prng() * 4) * bushScale)); // more/bigger clumps for larger bushes
    const bushRadius = (0.9 + prng() * 0.6) * bushScale;
    for (let i = 0; i < clusterCount; i++) {
        const angle = prng() * Math.PI * 2;
        const dist = prng() * bushRadius;
        const px = Math.cos(angle) * dist;
        const pz = Math.sin(angle) * dist;
        const size = (0.8 + prng() * 0.9) * bushScale; // random leaf-clump size for variety
        const py = groundY + size * 0.35 + prng() * 0.35;

        const leaf1 = BABYLON.MeshBuilder.CreatePlane('leaf', { size: size }, scene);
        leaf1.material = bushMat;
        leaf1.position.set(x + px, py, z + pz);
        leaf1.rotation.y = prng() * Math.PI * 2;
        leaf1.rotation.x = (prng() - 0.5) * 0.4;
        leaf1.parent = bushGroup;
        shadowGenerator.addShadowCaster(leaf1);

        const leaf2 = leaf1.clone('leaf2'); // cross the quads so it reads as leafy from any angle
        leaf2.rotation.y += Math.PI / 2;
        leaf2.parent = bushGroup;
        shadowGenerator.addShadowCaster(leaf2);
    }
    registerCullable(bushGroup, x, z);
    bushPositions.push({ x, z });
}

function spawnHouse(id, x, z) {
    const groundY = getTerrainHeight(x, z);
    const houseGroup = new BABYLON.TransformNode(`house_${id}`, scene);
    houseGroup.position.set(x, groundY, z);
    
    const wallMat = makeStandardMaterial('wMat', new BABYLON.Color3(0.65, 0.55, 0.45));
    const roofMat = makeStandardMaterial('rMat', new BABYLON.Color3(0.5, 0.2, 0.2));
    roofMat.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
    
    const back = BABYLON.MeshBuilder.CreateBox('w1', {width: 6, height: 3.5, depth: 0.5}, scene); back.position.set(0, 1.75, 2.75); back.parent = houseGroup; back.material = wallMat;
    const left = BABYLON.MeshBuilder.CreateBox('w2', {width: 0.5, height: 3.5, depth: 6}, scene); left.position.set(-2.75, 1.75, 0); left.parent = houseGroup; left.material = wallMat;
    const right = BABYLON.MeshBuilder.CreateBox('w3', {width: 0.5, height: 3.5, depth: 6}, scene); right.position.set(2.75, 1.75, 0); right.parent = houseGroup; right.material = wallMat;
    const fl = BABYLON.MeshBuilder.CreateBox('w4', {width: 2, height: 3.5, depth: 0.5}, scene); fl.position.set(-2, 1.75, -2.75); fl.parent = houseGroup; fl.material = wallMat;
    const fr = BABYLON.MeshBuilder.CreateBox('w5', {width: 2, height: 3.5, depth: 0.5}, scene); fr.position.set(2, 1.75, -2.75); fr.parent = houseGroup; fr.material = wallMat;
    
    const roof = BABYLON.MeshBuilder.CreateCylinder('roof', {height: 2.5, diameterTop: 0, diameterBottom: 8.5, tessellation: 4}, scene);
    roof.position.set(0, 4.75, 0); roof.rotation.y = Math.PI / 4; roof.parent = houseGroup; roof.material = roofMat;
    
    [back, left, right, fl, fr, roof].forEach(m => { shadowGenerator.addShadowCaster(m); m.receiveShadows = true; });

    destructibles.push({ id: `h_${id}_1`, node: houseGroup, meshes: [], hp: 9999, radius: 2.2, hoppable: false, topY: 999, offsetX: 0, offsetZ: 3.5 });
    destructibles.push({ id: `h_${id}_2`, node: houseGroup, meshes: [], hp: 9999, radius: 2.5, hoppable: false, topY: 999, offsetX: -3.0, offsetZ: 0 });
    destructibles.push({ id: `h_${id}_3`, node: houseGroup, meshes: [], hp: 9999, radius: 2.5, hoppable: false, topY: 999, offsetX: 3.0, offsetZ: 0 });
    
    houses.push({ id, x, z, radius: 2.8, roofMat, group: houseGroup });
    registerCullable(houseGroup, x, z);
    
    const crystal = BABYLON.MeshBuilder.CreatePolyhedron(`cryst_${id}`, {type: 1, size: 0.6}, scene);
    crystal.position.set(x, groundY + 1.5, z);
    crystal.material = makeUnlitMaterial('cmat', new BABYLON.Color3(0.2, 0.9, 0.8));
    items.push({ id: `item_${id}`, mesh: crystal, active: true, x, z });
}

async function initEnvironment() {
    const loadedTrees = await Promise.all([loadTreeVariant("sakura.glb"), loadTreeVariant("old_tree.glb", 1.9)]);
    oldTreeTemplate = loadedTrees[1];
    treeTemplates = loadedTrees.filter(t => t !== null);

    let objectCounter = 0;
    for (let i = 0; i < 260; i++) {
        const randX = (prng() - 0.5) * (worldSize - 20); const randZ = (prng() - 0.5) * (worldSize - 20);
        if (Math.abs(randX) < 15 && Math.abs(randZ) < 15) continue;
        if (Math.sqrt((randX - STADIUM_CENTER.x) ** 2 + (randZ - STADIUM_CENTER.z) ** 2) < STADIUM_EXCLUSION_RADIUS) continue;
        if (Math.sqrt((randX - mountainPeaks[2].x) ** 2 + (randZ - mountainPeaks[2].z) ** 2) < 20) continue; // keep the spawn portal area clear
        let rng = prng();
        if(rng < 0.04) spawnHouse(objectCounter++, randX, randZ);
        else if(rng < 0.32) spawnTree(objectCounter++, randX, randZ);
        else if(rng < 0.5) spawnStone(objectCounter++, randX, randZ);
        else spawnBush(randX, randZ); // bushes now make up the largest share (~50%)
    }

    // Second pass: trees and bushes only, doubling their count while leaving houses/stones as originally spawned
    for (let i = 0; i < 260; i++) {
        const randX = (prng() - 0.5) * (worldSize - 20); const randZ = (prng() - 0.5) * (worldSize - 20);
        if (Math.abs(randX) < 15 && Math.abs(randZ) < 15) continue;
        if (Math.sqrt((randX - STADIUM_CENTER.x) ** 2 + (randZ - STADIUM_CENTER.z) ** 2) < STADIUM_EXCLUSION_RADIUS) continue;
        if (Math.sqrt((randX - mountainPeaks[2].x) ** 2 + (randZ - mountainPeaks[2].z) ** 2) < 20) continue;
        if (prng() < 0.36) spawnTree(objectCounter++, randX, randZ); // matches the original tree:bush ratio (~36:64)
        else spawnBush(randX, randZ);
    }
}
let environmentReady = false;
initEnvironment().then(() => { environmentReady = true; buildMinimapBase(); buildForestEnvironment(); });

// --- STADIUM ARENA: tournament stage + tiered audience + cheering crowd ---
const arenaMat = makeStandardMaterial('arenaMat', new BABYLON.Color3(0.72, 0.68, 0.6));
const benchMat = makeStandardMaterial('benchMat', new BABYLON.Color3(0.55, 0.42, 0.3));
const stadiumWallMat = makeStandardMaterial('stadiumWallMat', new BABYLON.Color3(0.6, 0.58, 0.55));
const tileLightMat = makeStandardMaterial('tileLightMat', new BABYLON.Color3(0.85, 0.82, 0.72));
const tileDarkMat = makeStandardMaterial('tileDarkMat', new BABYLON.Color3(0.42, 0.38, 0.3));
const stadiumGateGlowMat = makeUnlitMaterial('stadiumGateGlowMat', new BABYLON.Color3(0.9, 0.15, 0.7), 0.85);
stadiumGateGlowMat.backFaceCulling = false;
const crowdColors = [
    new BABYLON.Color3(0.85, 0.2, 0.2), new BABYLON.Color3(0.2, 0.4, 0.85), new BABYLON.Color3(0.9, 0.8, 0.2),
    new BABYLON.Color3(0.2, 0.75, 0.35), new BABYLON.Color3(0.85, 0.45, 0.15), new BABYLON.Color3(0.8, 0.8, 0.85)
];

function isInStadiumEntranceGap(angle) {
    // Entrance faces the direction with the most terrain clearance at this stadium's location
    const diff = Math.abs(((angle - STADIUM_ENTRANCE_ANGLE + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    return diff < STADIUM_ENTRANCE_HALF_ANGLE;
}

function buildCrowdBase(color) {
    const body = BABYLON.MeshBuilder.CreateCapsule('crowdBody', { height: 1.1, radius: 0.22 }, scene);
    body.position.y = 0.55;
    const head = BABYLON.MeshBuilder.CreateSphere('crowdHead', { diameter: 0.34 }, scene);
    head.position.y = 1.25;
    const merged = BABYLON.Mesh.MergeMeshes([body, head], true, true, undefined, false, true);
    merged.material = makeUnlitMaterial('crowdMat_' + color.toHexString(), color);
    merged.isVisible = false;
    return merged;
}
const crowdBaseMeshes = crowdColors.map(buildCrowdBase);
const crowdInstances = []; // { inst, baseY, phase } used for the constant cheering bob

function spawnCrowdMember(x, z, y) {
    const base = crowdBaseMeshes[Math.floor(prng() * crowdBaseMeshes.length)];
    const inst = base.createInstance('crowdInst');
    inst.position.set(x, y, z);
    inst.rotation.y = prng() * Math.PI * 2;
    crowdInstances.push({ inst, baseY: y, phase: prng() * Math.PI * 2 });
    registerCullable(inst, x, z);
}

function buildStadium() {
    const cx = STADIUM_CENTER.x, cz = STADIUM_CENTER.z;
    const baseGroundY = getTerrainHeight(cx, cz);

    // Flat plaza beneath everything so terrain bumps don't poke through the structure
    const plaza = BABYLON.MeshBuilder.CreateDisc('stadiumPlaza', { radius: STADIUM_OUTER_RADIUS + 3, tessellation: 48 }, scene);
    plaza.rotation.x = Math.PI / 2;
    plaza.position.set(cx, baseGroundY - 0.05, cz);
    plaza.material = arenaMat;

    // The elevated fighting ring: a raised checkerboard tile platform at dead center.
    // Step off its edge and you drop down to the plaza below - that's the ring-out/elimination zone.
    const tileSize = (STADIUM_TILE_HALF * 2) / STADIUM_TILE_GRID;
    const tilePlatformY = baseGroundY + STADIUM_TILE_HEIGHT;
    for (let i = 0; i < STADIUM_TILE_GRID; i++) {
        for (let j = 0; j < STADIUM_TILE_GRID; j++) {
            const tx = cx - STADIUM_TILE_HALF + tileSize * (i + 0.5);
            const tz = cz - STADIUM_TILE_HALF + tileSize * (j + 0.5);
            const tile = BABYLON.MeshBuilder.CreateBox('fightTile', { width: tileSize * 0.98, height: 0.3, depth: tileSize * 0.98 }, scene);
            tile.position.set(tx, tilePlatformY, tz);
            tile.material = (i + j) % 2 === 0 ? tileLightMat : tileDarkMat;
            tile.receiveShadows = true;
            shadowGenerator.addShadowCaster(tile);
        }
    }
    // Solid support block beneath the tiles so the platform doesn't look like it's floating
    const tileSupport = BABYLON.MeshBuilder.CreateBox('tileSupport', { width: STADIUM_TILE_HALF * 2 * 0.97, height: STADIUM_TILE_HEIGHT, depth: STADIUM_TILE_HALF * 2 * 0.97 }, scene);
    tileSupport.position.set(cx, baseGroundY + STADIUM_TILE_HEIGHT / 2, cz);
    tileSupport.material = stadiumWallMat;
    tileSupport.receiveShadows = true;

    // Tiered audience seating, built ring-by-ring out of bench segments (skipping the entrance gap)
    for (let t = 0; t < STADIUM_TIER_COUNT; t++) {
        const tierRadius = STADIUM_ARENA_RADIUS + 1.5 + t * STADIUM_TIER_DEPTH;
        const tierY = baseGroundY + 0.4 + t * STADIUM_TIER_RISE;
        const segments = Math.round(tierRadius * 2.4); // more segments the further out the ring is
        for (let s = 0; s < segments; s++) {
            const angle = (s / segments) * Math.PI * 2;
            if (isInStadiumEntranceGap(angle)) continue;
            const bx = cx + Math.cos(angle) * tierRadius;
            const bz = cz + Math.sin(angle) * tierRadius;
            const arcLength = (Math.PI * 2 * tierRadius / segments) * 0.95;
            const bench = BABYLON.MeshBuilder.CreateBox('bench', { width: STADIUM_TIER_DEPTH * 1.05, height: STADIUM_TIER_RISE, depth: arcLength }, scene);
            bench.position.set(bx, tierY, bz);
            bench.rotation.y = -angle;
            bench.material = benchMat;
            bench.receiveShadows = true;
            shadowGenerator.addShadowCaster(bench);
            registerCullable(bench, bx, bz);

            // Seat a few crowd members on top of each bench segment
            const seatCount = 1 + Math.floor(prng() * 2);
            for (let c = 0; c < seatCount; c++) {
                const seatOffset = (c - (seatCount - 1) / 2) * 0.9;
                const sx = bx + Math.cos(angle + Math.PI / 2) * seatOffset;
                const sz = bz + Math.sin(angle + Math.PI / 2) * seatOffset;
                spawnCrowdMember(sx, sz, tierY + STADIUM_TIER_RISE / 2);
            }
        }
    }

    // Outer stadium wall enclosing the top tier, with a matching entrance gap
    const wallHeight = 3;
    const wallY = baseGroundY + 0.4 + STADIUM_TIER_COUNT * STADIUM_TIER_RISE + wallHeight / 2;
    const wallSegments = Math.round(STADIUM_OUTER_RADIUS * 1.6);
    for (let s = 0; s < wallSegments; s++) {
        const angle = (s / wallSegments) * Math.PI * 2;
        if (isInStadiumEntranceGap(angle)) continue;
        const wx = cx + Math.cos(angle) * STADIUM_OUTER_RADIUS;
        const wz = cz + Math.sin(angle) * STADIUM_OUTER_RADIUS;
        const segWidth = (Math.PI * 2 * STADIUM_OUTER_RADIUS / wallSegments) * 1.05;
        const wallSeg = BABYLON.MeshBuilder.CreateBox('stadiumWall', { width: segWidth, height: wallHeight, depth: 1 }, scene);
        wallSeg.position.set(wx, wallY, wz);
        wallSeg.rotation.y = -angle;
        wallSeg.material = stadiumWallMat;
        shadowGenerator.addShadowCaster(wallSeg);
        registerCullable(wallSeg, wx, wz);
    }

    // Entrance gate/door - the ONLY passable opening in the wall (collision already enforces this;
    // this is the visual marker so it actually reads as "the door" rather than just a gap)
    const gatePillarHeight = wallHeight + 2;
    const gateEdgeA = STADIUM_ENTRANCE_ANGLE + STADIUM_ENTRANCE_HALF_ANGLE;
    const gateEdgeB = STADIUM_ENTRANCE_ANGLE - STADIUM_ENTRANCE_HALF_ANGLE;
    const gateAx = cx + Math.cos(gateEdgeA) * STADIUM_OUTER_RADIUS, gateAz = cz + Math.sin(gateEdgeA) * STADIUM_OUTER_RADIUS;
    const gateBx = cx + Math.cos(gateEdgeB) * STADIUM_OUTER_RADIUS, gateBz = cz + Math.sin(gateEdgeB) * STADIUM_OUTER_RADIUS;
    [[gateAx, gateAz], [gateBx, gateBz]].forEach(([gx, gz], i) => {
        const pillar = BABYLON.MeshBuilder.CreateBox('gatePillar' + i, { width: 1.4, height: gatePillarHeight, depth: 1.4 }, scene);
        pillar.position.set(gx, baseGroundY + gatePillarHeight / 2, gz);
        pillar.material = stadiumWallMat;
        shadowGenerator.addShadowCaster(pillar);
        registerCullable(pillar, gx, gz);

        const beacon = BABYLON.MeshBuilder.CreateSphere('gateBeacon' + i, { diameter: 1.1 }, scene);
        beacon.position.set(gx, baseGroundY + gatePillarHeight + 0.4, gz);
        beacon.material = stadiumGateGlowMat;
        registerCullable(beacon, gx, gz);
    });

    // Glowing energy-field "door" spanning between the two pillars
    const gateGapDist = Math.sqrt((gateAx - gateBx) ** 2 + (gateAz - gateBz) ** 2);
    const gateDoor = BABYLON.MeshBuilder.CreatePlane('stadiumGateDoor', { width: gateGapDist * 0.94, height: gatePillarHeight * 0.9 }, scene);
    gateDoor.position.set((gateAx + gateBx) / 2, baseGroundY + gatePillarHeight * 0.45, (gateAz + gateBz) / 2);
    gateDoor.rotation.y = Math.atan2(gateBx - gateAx, gateBz - gateAz);
    gateDoor.material = stadiumGateGlowMat;
    registerCullable(gateDoor, (gateAx + gateBx) / 2, (gateAz + gateBz) / 2);

    scene.registerBeforeRender(() => {
        const t = performance.now() / 450;
        stadiumGateGlowMat.emissiveColor.set(0.9, 0.1 + Math.sin(t) * 0.08, 0.65 + Math.sin(t * 1.4) * 0.2);
    });
}
buildStadium();

// --- SPAWN PORTAL: the player starts atop a mountain peak, stepping out of a glowing portal ---
const SPAWN_MOUNTAIN = mountainPeaks[2]; // { x: 75, z: -75, r: 45, h: 24 } - the tallest peak
const spawnDirRawX = 0 - SPAWN_MOUNTAIN.x; const spawnDirRawZ = 0 - SPAWN_MOUNTAIN.z; // face back toward the main map
const spawnDirLen = Math.sqrt(spawnDirRawX * spawnDirRawX + spawnDirRawZ * spawnDirRawZ);
const spawnDirX = spawnDirRawX / spawnDirLen; const spawnDirZ = spawnDirRawZ / spawnDirLen;

function getSpawnPoint() {
    const y = getTerrainHeight(SPAWN_MOUNTAIN.x, SPAWN_MOUNTAIN.z);
    return new BABYLON.Vector3(SPAWN_MOUNTAIN.x + spawnDirX * 4, y, SPAWN_MOUNTAIN.z + spawnDirZ * 4);
}

const portalFrameMat = makeStandardMaterial('portalFrameMat', new BABYLON.Color3(0.12, 0.12, 0.15));
const portalGlowMat = makeUnlitMaterial('portalGlowMat', new BABYLON.Color3(0.1, 0.7, 1), 0.85);
portalGlowMat.backFaceCulling = false;

function buildSpawnPortal() {
    const py = getTerrainHeight(SPAWN_MOUNTAIN.x, SPAWN_MOUNTAIN.z);
    const portalGroup = new BABYLON.TransformNode('spawnPortal', scene);
    portalGroup.position.set(SPAWN_MOUNTAIN.x, py, SPAWN_MOUNTAIN.z);
    portalGroup.rotation.y = Math.atan2(spawnDirX, spawnDirZ);

    const pillarL = BABYLON.MeshBuilder.CreateBox('portalPillarL', { width: 0.5, height: 4.5, depth: 0.5 }, scene);
    pillarL.position.set(-1.6, 2.25, 0); pillarL.material = portalFrameMat; pillarL.parent = portalGroup;
    shadowGenerator.addShadowCaster(pillarL);
    const pillarR = pillarL.clone('portalPillarR'); pillarR.position.x = 1.6; pillarR.parent = portalGroup;
    shadowGenerator.addShadowCaster(pillarR);
    const lintel = BABYLON.MeshBuilder.CreateBox('portalLintel', { width: 3.7, height: 0.5, depth: 0.5 }, scene);
    lintel.position.set(0, 4.5, 0); lintel.material = portalFrameMat; lintel.parent = portalGroup;
    shadowGenerator.addShadowCaster(lintel);

    const glow = BABYLON.MeshBuilder.CreatePlane('portalGlow', { width: 2.9, height: 4 }, scene);
    glow.position.set(0, 2.25, 0.02); glow.material = portalGlowMat; glow.parent = portalGroup;

    const portalLight = new BABYLON.PointLight('portalLight', new BABYLON.Vector3(0, 2.25, 0.5), scene);
    portalLight.diffuse = new BABYLON.Color3(0.2, 0.8, 1); portalLight.intensity = 0.9; portalLight.range = 14;
    portalLight.parent = portalGroup;

    // Gentle animated shimmer so the portal reads as "alive" rather than a static texture
    scene.registerBeforeRender(() => {
        const t = performance.now() / 500;
        portalGlowMat.emissiveColor.set(0.08 + Math.sin(t) * 0.05, 0.55 + Math.sin(t * 1.3) * 0.25, 1);
        glow.rotation.z = t * 0.15;
    });
    registerCullable(portalGroup, SPAWN_MOUNTAIN.x, SPAWN_MOUNTAIN.z);
}
buildSpawnPortal();

// --- ANIMALS: cows and goats that wander between bushes, graze a bit, then move to another one ---
const animals = []; // { root, walkAnim, state, target, eatUntil, cullEntry }
const animalTemplates = {}; // filename -> { root, walkAnim } (hidden source used for cloning)

async function loadAnimalTemplate(filename, targetHeight) {
    try {
        const result = await BABYLON.SceneLoader.ImportMeshAsync("", "objects/", filename, scene);
        const root = new BABYLON.TransformNode(filename + '_root', scene);
        const meshList = result.meshes.filter(m => m.getTotalVertices && m.getTotalVertices() > 0);
        result.meshes.forEach(m => { if (m.parent === null) m.parent = root; });
        if (meshList.length === 0) { root.dispose(); return null; }

        function computeWorldBounds() {
            let min = null, max = null;
            meshList.forEach(m => {
                if (m.refreshBoundingInfo) m.refreshBoundingInfo(true);
                m.computeWorldMatrix(true);
                const info = m.getBoundingInfo();
                const bMin = info.boundingBox.minimumWorld, bMax = info.boundingBox.maximumWorld;
                min = min ? BABYLON.Vector3.Minimize(min, bMin) : bMin.clone();
                max = max ? BABYLON.Vector3.Maximize(max, bMax) : bMax.clone();
            });
            return { min, max };
        }
        const bounds = computeWorldBounds();
        const rawHeight = bounds.max.y - bounds.min.y;
        if (rawHeight > 0.01) {
            const scaleFactor = targetHeight / rawHeight;
            result.meshes.forEach(m => { if (m.parent === root) m.scaling.scaleInPlace(scaleFactor); });
            const rescaled = computeWorldBounds();
            result.meshes.forEach(m => { if (m.parent === root) m.position.y -= rescaled.min.y; });
        }
        meshList.forEach(m => { shadowGenerator.addShadowCaster(m); m.receiveShadows = true; });
        const walkAnim = result.animationGroups.find(g => /walk/i.test(g.name)) || result.animationGroups[0] || null;
        const attackAnim = result.animationGroups.find(g => /attack|bite|bark|hit|strike|melee/i.test(g.name))
            || result.animationGroups.find(g => g !== walkAnim) // fall back to any OTHER clip besides walk (likely the attack, even if unusually named)
            || null;
        if (walkAnim) walkAnim.stop();
        if (attackAnim) attackAnim.stop();
        root.setEnabled(false);
        return { root, walkAnim, attackAnim };
    } catch (e) {
        console.warn(`Could not load ${filename} - skipping this animal type.`, e);
        return null;
    }
}

// Cloning a mesh hierarchy does NOT automatically clone its AnimationGroup (animations target specific
// node instances). This retargets a walk animation onto a freshly cloned hierarchy by matching node names.
function cloneWalkAnimForInstance(sourceAnim, clonedRoot) {
    if (!sourceAnim) return null;
    try {
        const nameMap = {};
        clonedRoot.getDescendants(false).forEach(n => { nameMap[n.name] = n; });
        const newAnim = sourceAnim.clone(sourceAnim.name + '_' + clonedRoot.name, (oldTarget) => (oldTarget && nameMap[oldTarget.name]) || oldTarget);
        newAnim.stop();
        return newAnim;
    } catch (e) {
        return null; // the clone will just stand still instead of playing a walk cycle - not fatal
    }
}

function pickGrazeTarget(fromX, fromZ) {
    if (bushPositions.length === 0) return null;
    const far = bushPositions.filter(b => (b.x - fromX) ** 2 + (b.z - fromZ) ** 2 > 4);
    const pool = far.length > 0 ? far : bushPositions;
    pool.sort((a, b) => ((a.x - fromX) ** 2 + (a.z - fromZ) ** 2) - ((b.x - fromX) ** 2 + (b.z - fromZ) ** 2));
    const nearest = pool.slice(0, Math.min(5, pool.length)); // pick among the 5 nearest so they don't all beeline identically
    return nearest[Math.floor(Math.random() * nearest.length)];
}

function spawnAnimal(templateKey, x, z) {
    const template = animalTemplates[templateKey];
    if (!template) return;
    const clone = template.root.clone('animal_' + templateKey + '_' + x + '_' + z);
    clone.setEnabled(true);
    clone.position.set(x, getTerrainHeight(x, z), z);
    const walkAnim = cloneWalkAnimForInstance(template.walkAnim, clone);
    const cullEntry = registerCullable(clone, x, z);
    animals.push({ root: clone, walkAnim, state: 'walking', target: pickGrazeTarget(x, z), eatUntil: 0, cullEntry, facingOffset: template.facingOffset || 0 });
}

const ANIMAL_SPEED = 2.2; // units/sec, slower than the player
function updateAnimals(delta) {
    const nowSec = performance.now() / 1000;
    for (const a of animals) {
        if (a.state === 'eating') {
            if (nowSec >= a.eatUntil) { a.state = 'walking'; a.target = pickGrazeTarget(a.root.position.x, a.root.position.z); if (a.walkAnim) a.walkAnim.start(true); }
            continue;
        }
        if (!a.target) { a.target = pickGrazeTarget(a.root.position.x, a.root.position.z); if (!a.target) continue; }
        const dx = a.target.x - a.root.position.x; const dz = a.target.z - a.root.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < 1.3) {
            a.state = 'eating'; a.eatUntil = nowSec + 3 + Math.random() * 3;
            if (a.walkAnim) a.walkAnim.stop();
            continue;
        }
        const nx = dx / dist, nz = dz / dist; const moveDist = ANIMAL_SPEED * delta;
        a.root.position.x += nx * moveDist; a.root.position.z += nz * moveDist;
        a.root.position.y = getTerrainHeight(a.root.position.x, a.root.position.z);
        a.root.rotation.y = Math.atan2(nx, nz) + a.facingOffset;
        if (a.walkAnim && !a.walkAnim.isPlaying) a.walkAnim.start(true);
        a.cullEntry.x = a.root.position.x; a.cullEntry.z = a.root.position.z; // keep the culling system tracking their live position
    }
}
scene.registerBeforeRender(() => { if (animals.length > 0) updateAnimals(frameDeltaSeconds); });

Promise.all([
    loadAnimalTemplate('cow.glb', 1.3),
    loadAnimalTemplate('goat.glb', 1.0)
]).then(([cow, goat]) => {
    if (cow) { cow.facingOffset = -Math.PI / 2; animalTemplates.cow = cow; } // model forward axis correction (was overcorrected the other way, causing a "moonwalk" look)
    if (goat) animalTemplates.goat = goat;
    const available = Object.keys(animalTemplates);
    if (available.length === 0) return;

    const ANIMAL_COUNT = 24;
    for (let i = 0; i < ANIMAL_COUNT; i++) {
        const ax = (animalRng() - 0.5) * (worldSize - 40); const az = (animalRng() - 0.5) * (worldSize - 40);
        if (Math.abs(ax) < 15 && Math.abs(az) < 15) continue; // clear of spawn
        if (Math.sqrt((ax - STADIUM_CENTER.x) ** 2 + (az - STADIUM_CENTER.z) ** 2) < STADIUM_EXCLUSION_RADIUS) continue; // clear of stadium
        if (Math.sqrt((ax - mountainPeaks[2].x) ** 2 + (az - mountainPeaks[2].z) ** 2) < 20) continue; // clear of the spawn portal
        const key = available[Math.floor(animalRng() * available.length)];
        spawnAnimal(key, ax, az);
    }
});

// --- MAGICAL FOREST: a separate creepy zone, reached through a door far from the stadium ---
const FOREST_CENTER = { x: 2000, z: 0 }; // far outside the main map's bounds, so it never interferes with it
const FOREST_RADIUS = 90;
const FOREST_DOOR_MAIN = { x: 0, z: -115 }; // door location on the main map (edge, far from the stadium)
const FOREST_MAIN_LANDING = { x: 0, z: -105 }; // where you appear back on the main map after returning
const FOREST_RETURN_DOOR = { x: FOREST_CENTER.x, z: FOREST_CENTER.z + FOREST_RADIUS - 10 }; // door inside the forest
const FOREST_ENTRY_LANDING = { x: FOREST_CENTER.x, z: FOREST_CENTER.z + FOREST_RADIUS - 20 }; // where you appear inside the forest

function isInForestZone(x, z) {
    return Math.sqrt((x - FOREST_CENTER.x) ** 2 + (z - FOREST_CENTER.z) ** 2) < FOREST_RADIUS + 15;
}

const forestGroundMat = makeStandardMaterial('forestGroundMat', new BABYLON.Color3(0.07, 0.09, 0.06));
const forestDoorGlowMat = makeUnlitMaterial('forestDoorGlowMat', new BABYLON.Color3(0.55, 0.05, 0.75), 0.85);
forestDoorGlowMat.backFaceCulling = false;

function buildDoorStructure(x, z, facingX, facingZ, glowMat) {
    const baseY = getTerrainHeight(x, z);
    const group = new BABYLON.TransformNode('door_' + x + '_' + z, scene);
    group.position.set(x, baseY, z);
    group.rotation.y = Math.atan2(facingX, facingZ);

    const frameMat = makeStandardMaterial('doorFrameMat_' + x + '_' + z, new BABYLON.Color3(0.1, 0.1, 0.12));
    const pillarL = BABYLON.MeshBuilder.CreateBox('doorPillarL', { width: 0.5, height: 4.5, depth: 0.5 }, scene);
    pillarL.position.set(-1.6, 2.25, 0); pillarL.material = frameMat; pillarL.parent = group;
    shadowGenerator.addShadowCaster(pillarL);
    const pillarR = pillarL.clone('doorPillarR'); pillarR.position.x = 1.6; pillarR.parent = group;
    shadowGenerator.addShadowCaster(pillarR);
    const lintel = BABYLON.MeshBuilder.CreateBox('doorLintel', { width: 3.7, height: 0.5, depth: 0.5 }, scene);
    lintel.position.set(0, 4.5, 0); lintel.material = frameMat; lintel.parent = group;
    shadowGenerator.addShadowCaster(lintel);

    const glow = BABYLON.MeshBuilder.CreatePlane('doorGlow', { width: 2.9, height: 4 }, scene);
    glow.position.set(0, 2.25, 0.02); glow.material = glowMat; glow.parent = group;

    registerCullable(group, x, z);
    return group;
}

function buildForestGround() {
    const groundSize = FOREST_RADIUS * 2 + 20;
    const fGround = BABYLON.MeshBuilder.CreateGround('forestGround', { width: groundSize, height: groundSize, subdivisions: 60 }, scene);
    fGround.position.set(FOREST_CENTER.x, 0, FOREST_CENTER.z);
    const positions = fGround.getVerticesData(BABYLON.VertexBuffer.PositionKind);
    for (let i = 0; i < positions.length; i += 3) {
        positions[i + 1] = getTerrainHeight(positions[i] + FOREST_CENTER.x, positions[i + 2] + FOREST_CENTER.z);
    }
    fGround.updateVerticesData(BABYLON.VertexBuffer.PositionKind, positions);
    fGround.createNormals(true);
    fGround.material = forestGroundMat;
    fGround.receiveShadows = true;
}

function buildForestEnvironment() {
    buildForestGround();
    buildDoorStructure(FOREST_DOOR_MAIN.x, FOREST_DOOR_MAIN.z, 0, 1, forestDoorGlowMat); // faces into the main map
    buildDoorStructure(FOREST_RETURN_DOOR.x, FOREST_RETURN_DOOR.z, 0, -1, forestDoorGlowMat); // faces back out toward the main map direction

    let forestObjCounter = 90000; // high offset so ids never collide with the main map's destructibles
    const denseCount = 220;
    for (let i = 0; i < denseCount; i++) {
        const angle = forestRng() * Math.PI * 2; const dist = forestRng() * (FOREST_RADIUS - 8);
        const fx = FOREST_CENTER.x + Math.cos(angle) * dist; const fz = FOREST_CENTER.z + Math.sin(angle) * dist;
        if (Math.sqrt((fx - FOREST_ENTRY_LANDING.x) ** 2 + (fz - FOREST_ENTRY_LANDING.z) ** 2) < 8) continue; // keep the landing spot clear
        const rng = forestRng();
        if (rng < 0.55) spawnTree(forestObjCounter++, fx, fz, oldTreeTemplate); // old, gnarled trees only - no cherry blossoms here
        else if (rng < 0.8) spawnStone(forestObjCounter++, fx, fz);
        else spawnBush(fx, fz);
    }
}

// --- Forest monsters: chase and attack the player when in range ---
const monsters = [];
let monsterTemplate = null;
const MONSTER_DETECT_RANGE = 18;
const MONSTER_ATTACK_RANGE = 2.2;
const MONSTER_SPEED = 3.2;
const MONSTER_ATTACK_DAMAGE = 1;
const MONSTER_ATTACK_COOLDOWN = 1.5;

const MONSTER_MAX_HP = 6;
function spawnMonster(x, z) {
    if (!monsterTemplate) return;
    const clone = monsterTemplate.root.clone('monster_' + x + '_' + z);
    clone.setEnabled(true);
    clone.position.set(x, getTerrainHeight(x, z), z);
    const walkAnim = cloneWalkAnimForInstance(monsterTemplate.walkAnim, clone);
    const attackAnim = cloneWalkAnimForInstance(monsterTemplate.attackAnim, clone);
    const cullEntry = registerCullable(clone, x, z);
    clone.metadata = { isMonster: true };
    createFloatingHPBar(clone);
    const monster = { root: clone, walkAnim, attackAnim, cullEntry, lastAttackTime: 0, isAttacking: false, hp: MONSTER_MAX_HP };
    updateFloatingHPBar(clone, monster.hp, MONSTER_MAX_HP);
    monsters.push(monster);
}

// Brief scale-pulse used both when a monster takes damage AND (as a fallback) when it attacks without its own attack clip
function pulseMonster(monster) {
    monster.root.scaling.scaleInPlace(1.12);
    setTimeout(() => { if (monster.hp > 0) monster.root.scaling.scaleInPlace(1 / 1.12); }, 120);
}

function damageMonster(monster, damage) {
    if (monster.hp <= 0) return;
    monster.hp = Math.max(0, monster.hp - damage);
    updateFloatingHPBar(monster.root, monster.hp, MONSTER_MAX_HP);
    playImpactSound();
    if (monster.hp <= 0) {
        unregisterCullable(monster.cullEntry);
        monster.root.dispose();
        const idx = monsters.indexOf(monster);
        if (idx >= 0) monsters.splice(idx, 1);
    } else {
        pulseMonster(monster); // hit reaction so damage feels registered even without a dedicated hit-react animation
    }
}

const MONSTER_LUNGE_DURATION = 0.5; // seconds
function updateMonsters(delta) {
    if (!playerMesh || monsters.length === 0) return;
    const nowSec = performance.now() / 1000;
    for (const m of monsters) {
        // Let an in-progress attack animation (or fallback lunge) finish before resuming normal chase/movement
        if (m.isAttacking) {
            if (m.attackAnim && m.attackAnim.isPlaying) { m.cullEntry.x = m.root.position.x; m.cullEntry.z = m.root.position.z; continue; }
            if (m.lungeElapsed !== undefined) {
                m.lungeElapsed += delta;
                const t = Math.min(1, m.lungeElapsed / MONSTER_LUNGE_DURATION);
                const moveT = Math.min(1, t / 0.6); // reaches the target quickly, then holds
                m.root.position.x = m.lungeStartX + (m.lungeTargetX - m.lungeStartX) * moveT;
                m.root.position.z = m.lungeStartZ + (m.lungeTargetZ - m.lungeStartZ) * moveT;
                m.root.position.y = getTerrainHeight(m.root.position.x, m.root.position.z) + Math.sin(t * Math.PI) * 0.35; // hop arc
                if (!m.lunged && t >= 0.5) { m.lunged = true; pulseMonster(m); takeDamage(MONSTER_ATTACK_DAMAGE); }
                if (t >= 1) { m.isAttacking = false; m.lungeElapsed = undefined; m.lunged = false; }
                m.cullEntry.x = m.root.position.x; m.cullEntry.z = m.root.position.z;
                continue;
            }
            m.isAttacking = false;
        }

        const dx = playerMesh.position.x - m.root.position.x; const dz = playerMesh.position.z - m.root.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < MONSTER_DETECT_RANGE && dist > 0.01) {
            m.root.rotation.y = Math.atan2(dx, dz); // always face the player once alerted
            if (dist > MONSTER_ATTACK_RANGE) {
                const nx = dx / dist, nz = dz / dist; const moveDist = MONSTER_SPEED * delta;
                m.root.position.x += nx * moveDist; m.root.position.z += nz * moveDist;
                m.root.position.y = getTerrainHeight(m.root.position.x, m.root.position.z);
                if (m.walkAnim && !m.walkAnim.isPlaying) m.walkAnim.start(true);
            } else {
                if (m.walkAnim && m.walkAnim.isPlaying) m.walkAnim.stop();
                if (nowSec - m.lastAttackTime > MONSTER_ATTACK_COOLDOWN) {
                    m.lastAttackTime = nowSec;
                    if (m.attackAnim) {
                        m.isAttacking = true;
                        m.attackAnim.start(false, 1.0);
                        setTimeout(() => takeDamage(MONSTER_ATTACK_DAMAGE), 350); // roughly sync damage with the animation's impact
                    } else {
                        // No attack clip in this model - lunge toward the player, then use the same "hit" pulse as the attack cue
                        m.isAttacking = true; m.lungeElapsed = 0; m.lunged = false;
                        const nx = dx / dist, nz = dz / dist;
                        const lungeDist = Math.min(Math.max(dist - 0.8, 0), 1.4); // hop forward but don't fully overlap the player
                        m.lungeStartX = m.root.position.x; m.lungeStartZ = m.root.position.z;
                        m.lungeTargetX = m.root.position.x + nx * lungeDist;
                        m.lungeTargetZ = m.root.position.z + nz * lungeDist;
                    }
                }
            }
        } else if (m.walkAnim && m.walkAnim.isPlaying) { m.walkAnim.stop(); }
        m.cullEntry.x = m.root.position.x; m.cullEntry.z = m.root.position.z;
    }
}
scene.registerBeforeRender(() => { if (monsters.length > 0) updateMonsters(frameDeltaSeconds); });

// --- Door teleport triggers + zone-based atmosphere swap ---
let lastTeleportTime = 0;
const TELEPORT_COOLDOWN = 2;
function updateForestDoors() {
    if (!playerMesh) return;
    const nowSec = performance.now() / 1000;
    if (nowSec - lastTeleportTime < TELEPORT_COOLDOWN) return;
    const px = playerMesh.position.x, pz = playerMesh.position.z;

    if (Math.sqrt((px - FOREST_DOOR_MAIN.x) ** 2 + (pz - FOREST_DOOR_MAIN.z) ** 2) < 3) {
        playerMesh.position.set(FOREST_ENTRY_LANDING.x, getTerrainHeight(FOREST_ENTRY_LANDING.x, FOREST_ENTRY_LANDING.z), FOREST_ENTRY_LANDING.z);
        lastTeleportTime = nowSec; return;
    }
    if (Math.sqrt((px - FOREST_RETURN_DOOR.x) ** 2 + (pz - FOREST_RETURN_DOOR.z) ** 2) < 3) {
        playerMesh.position.set(FOREST_MAIN_LANDING.x, getTerrainHeight(FOREST_MAIN_LANDING.x, FOREST_MAIN_LANDING.z), FOREST_MAIN_LANDING.z);
        lastTeleportTime = nowSec; return;
    }
}
scene.registerBeforeRender(updateForestDoors);

const NORMAL_ATMOSPHERE = { fogColor: new BABYLON.Color3(0.53, 0.72, 0.85), fogDensity: 0.012, clearColor: new BABYLON.Color4(0.53, 0.72, 0.85, 1), hemi: 0.55, sun: 0.9 };
const FOREST_ATMOSPHERE = { fogColor: new BABYLON.Color3(0.04, 0.04, 0.06), fogDensity: 0.035, clearColor: new BABYLON.Color4(0.04, 0.04, 0.06, 1), hemi: 0.16, sun: 0.12 };
let wasInForestZone = false;
function updateZoneAtmosphere() {
    if (!playerMesh) return;
    const nowInForest = isInForestZone(playerMesh.position.x, playerMesh.position.z);
    if (nowInForest !== wasInForestZone) {
        const preset = nowInForest ? FOREST_ATMOSPHERE : NORMAL_ATMOSPHERE;
        scene.fogColor = preset.fogColor; scene.fogDensity = preset.fogDensity; scene.clearColor = preset.clearColor;
        hemiLight.intensity = preset.hemi; sunLight.intensity = preset.sun;
        wasInForestZone = nowInForest;
    }
}
scene.registerBeforeRender(updateZoneAtmosphere);

loadAnimalTemplate('monster.glb', 2.2).then(template => {
    if (!template) { console.warn('monster.glb failed to load - the Magical Forest will be monster-free for now.'); return; }
    monsterTemplate = template;
    const MONSTER_COUNT = 16;
    for (let i = 0; i < MONSTER_COUNT; i++) {
        const angle = monsterRng() * Math.PI * 2; const dist = 15 + monsterRng() * (FOREST_RADIUS - 25);
        spawnMonster(FOREST_CENTER.x + Math.cos(angle) * dist, FOREST_CENTER.z + Math.sin(angle) * dist);
    }
});

// Crowd cheering animation - a constant gentle bob/stretch, always active regardless of proximity
scene.registerBeforeRender(() => {
    const t = performance.now() / 1000;
    for (const c of crowdInstances) {
        c.inst.position.y = c.baseY + Math.sin(t * 3 + c.phase) * 0.12;
        c.inst.scaling.y = 1 + Math.sin(t * 3 + c.phase) * 0.05;
    }
});

// Ring-out / elimination tracking for the elevated fighting tiles
let wasOnFightingTiles = false;
let stadiumEliminationCooldown = false;
let fallingFromRingOut = false;

// Ambient crowd-cheering sound: fades in as the player nears/enters the stadium
let stadiumAudioReady = false; let crowdMasterGain = null;
function ensureStadiumAudio() {
    if (stadiumAudioReady || !audioCtx) return;
    stadiumAudioReady = true;

    const bufferSize = audioCtx.sampleRate * 2;
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const noise = audioCtx.createBufferSource(); noise.buffer = buffer; noise.loop = true;

    const filter = audioCtx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 1000; filter.Q.value = 0.6;

    // Tremolo LFO so the crowd bed pulses like continuous cheering rather than flat static
    const tremolo = audioCtx.createGain(); tremolo.gain.value = 0.7;
    const lfo = audioCtx.createOscillator(); lfo.frequency.value = 2.2;
    const lfoGain = audioCtx.createGain(); lfoGain.gain.value = 0.3;
    lfo.connect(lfoGain); lfoGain.connect(tremolo.gain); lfo.start();

    crowdMasterGain = audioCtx.createGain(); crowdMasterGain.gain.value = 0;
    noise.connect(filter); filter.connect(tremolo); tremolo.connect(crowdMasterGain); crowdMasterGain.connect(audioCtx.destination);
    noise.start();
}

const STADIUM_AUDIBLE_RANGE = STADIUM_OUTER_RADIUS + 25;
function updateStadiumProximity() {
    if (!playerMesh) return;
    const dx = playerMesh.position.x - STADIUM_CENTER.x; const dz = playerMesh.position.z - STADIUM_CENTER.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist < STADIUM_AUDIBLE_RANGE) ensureStadiumAudio();
    if (crowdMasterGain && audioCtx) {
        const targetGain = dist < STADIUM_AUDIBLE_RANGE ? Math.max(0, 0.35 * (1 - dist / STADIUM_AUDIBLE_RANGE) + 0.1) : 0;
        crowdMasterGain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 1.0);
    }
}
scene.registerBeforeRender(updateStadiumProximity);

function damageDestructible(obj, damage = 1, broadcast = true, excludePeerId = null) {
    obj.hp -= damage;
    if (obj.hp >= 9999) return;
    playImpactSound();
    if (broadcast) broadcastToAll({ type: 'HIT_OBJ', id: obj.id, damage: damage }, excludePeerId);
    
    if (obj.hp === 1) { obj.meshes.forEach(m => { m.rotation.x += 0.15; if (m.material) m.material.diffuseColor = new BABYLON.Color3(0.2, 0.2, 0.2); }); } 
    else if (obj.hp <= 0) {
        const spawnPos = obj.node.position;
        for (let i = 0; i < 6; i++) {
            const debris = BABYLON.MeshBuilder.CreateBox('debris', { size: 0.5 }, scene);
            debris.position.set(spawnPos.x + (Math.random()-0.5), spawnPos.y + 1 + Math.random(), spawnPos.z + (Math.random()-0.5));
            debris.material = obj.mat;
            let vX = (Math.random() - 0.5) * 0.4; let vY = 0.2 + Math.random() * 0.3; let vZ = (Math.random() - 0.5) * 0.4;
            visualEffects.push({
                mesh: debris, life: 0, maxLife: 30 + Math.random() * 15,
                update: function () {
                    this.life++; vY += DEBRIS_GRAVITY; this.mesh.position.addInPlace(new BABYLON.Vector3(vX, vY, vZ));
                    this.mesh.rotation.x += 0.1; this.mesh.rotation.y += 0.2; this.mesh.scaling.scaleInPlace(0.92); return this.life >= this.maxLife;
                }
            });
        }
        obj.meshes.forEach(m => m.dispose()); obj.node.dispose();
        const index = destructibles.indexOf(obj); if (index > -1) destructibles.splice(index, 1);
    }
}

// --- 4. CHARACTERS & FLOATING HP BARS ---
const characters = [
    { name: 'Bulakdat', element: 'Fire', color: 0xff3333, weapon: 'sword' }, { name: 'Coring', element: 'Water', color: 0x3366ff, weapon: 'staff' },
    { name: 'Kolungo', element: 'Earth', color: 0x8B4513, weapon: 'hammer' }, { name: 'Tipaklong', element: 'Air', color: 0xeeeeee, weapon: 'daggers' },
    { name: 'Blacksmith', element: 'Steel', color: 0xaaaaaa, weapon: null, isGLB: true, glbFile: 'Blacksmith_walk.glb' },
    { name: 'Nerd', element: 'Steel', color: 0xaaaaaa, weapon: null, isGLB: true, glbFile: 'nerd_walk.glb' }
];

let activeCharIndex = 0; let playerMesh; let playerHP = 10; const MAX_HP = 10;
const remotePlayers = new Map();
let localHouseId = 0;

function createFloatingHPBar(parentMesh) {
    const bg = BABYLON.MeshBuilder.CreatePlane("hpBg", { width: 1.5, height: 0.2 }, scene);
    bg.parent = parentMesh; bg.position.y = 2.6; bg.billboardMode = BABYLON.Mesh.BILLBOARDMODE_ALL; bg.material = makeUnlitMaterial('bgMat', new BABYLON.Color3(0.1, 0.1, 0.1));
    const fill = BABYLON.MeshBuilder.CreatePlane("hpFill", { width: 1.45, height: 0.15 }, scene);
    fill.parent = bg; fill.position.z = -0.01; fill.material = makeUnlitMaterial('fillMat', new BABYLON.Color3(0.2, 0.9, 0.2));
    parentMesh.metadata.hpFill = fill;
}

function updateFloatingHPBar(mesh, currentHp, maxHp = MAX_HP) {
    if (!mesh || !mesh.metadata || !mesh.metadata.hpFill) return;
    const pct = Math.max(0, Math.min(1, currentHp / maxHp));
    mesh.metadata.hpFill.scaling.x = pct; mesh.metadata.hpFill.position.x = -(1.45 - (1.45 * pct)) / 2; 
    mesh.metadata.hpFill.material.emissiveColor = mesh.metadata.isMonster
        ? new BABYLON.Color3(1, 0.55, 0.05)
        : (pct < 0.4 ? new BABYLON.Color3(0.9, 0.2, 0.2) : new BABYLON.Color3(0.2, 0.9, 0.2));
}

function takeDamage(amount) {
    playerHP = Math.max(0, playerHP - amount); updateFloatingHPBar(playerMesh, playerHP); playImpactSound();
    if (playerHP <= 0) { alert("You were defeated! Respawning..."); playerHP = MAX_HP; updateFloatingHPBar(playerMesh, playerHP); playerMesh.position.copyFrom(getSpawnPoint()); }
}

function attachWeapon(rightArmPivot, leftArmPivot, weaponType, shadowList) {
    const steelMat = makeStandardMaterial('steelMat', new BABYLON.Color3(0.75, 0.76, 0.8)); const darkMat = makeStandardMaterial('darkMat', new BABYLON.Color3(0.25, 0.2, 0.15));
    if (weaponType === 'sword') { const blade = BABYLON.MeshBuilder.CreateBox('b', { width: 0.06, height: 0.7, depth: 0.02 }, scene); blade.material = steelMat; blade.position.set(0, -0.75, 0.05); blade.rotation.x = -0.25; blade.parent = rightArmPivot; shadowList.push(blade); }
    else if (weaponType === 'staff') { const pole = BABYLON.MeshBuilder.CreateCylinder('p', { height: 1.1, diameter: 0.06 }, scene); pole.material = darkMat; pole.position.set(0, -0.9, 0); pole.parent = rightArmPivot; shadowList.push(pole); }
    else if (weaponType === 'hammer') { const handle = BABYLON.MeshBuilder.CreateCylinder('h', { height: 0.9, diameter: 0.08 }, scene); handle.material = darkMat; handle.position.set(0, -0.8, 0); handle.parent = rightArmPivot; shadowList.push(handle); }
    else if (weaponType === 'daggers') { [rightArmPivot, leftArmPivot].forEach(pivot => { const dagger = BABYLON.MeshBuilder.CreateBox('d', { width: 0.05, height: 0.35, depth: 0.02 }, scene); dagger.material = steelMat; dagger.position.set(0, -0.65, 0.03); dagger.parent = pivot; shadowList.push(dagger); }); }
}

// --- Experimental: load custom GLB characters, each with their own baked-in walk animation ---
const glbTemplates = {}; // filename -> { root, walkAnim, gestureAnims } once loaded
const glbLoadPromises = {}; // filename -> in-flight/completed promise
function loadGLBCharacter(filename, charIndex) {
    if (glbLoadPromises[filename]) return glbLoadPromises[filename];
    glbLoadPromises[filename] = BABYLON.SceneLoader.ImportMeshAsync("", "objects/", filename, scene).then(result => {
        const root = new BABYLON.TransformNode(filename + '_root', scene);
        const meshList = result.meshes.filter(m => m.getTotalVertices && m.getTotalVertices() > 0);
        result.meshes.forEach(m => { if (m.parent === null) m.parent = root; });
        meshList.forEach(m => {
            shadowGenerator.addShadowCaster(m); m.receiveShadows = true;
            // Render every part unconditionally: some sub-meshes in these exports have inverted normals,
            // so backface culling was hiding the wrong side of those pieces (missing neck, "eyes at the back", etc).
            // Also bypass frustum culling so nothing gets dropped due to stale/incorrect bounding info after scaling.
            if (m.material) {
                const mats = m.material.subMaterials || [m.material];
                mats.forEach(mat => {
                    if (!mat) return;
                    mat.backFaceCulling = false;
                    // Alpha-BLEND requires back-to-front triangle sorting; combined with double-sided
                    // rendering this was making the opaque body disappear behind hair from some angles.
                    // Alpha-TEST is a hard cutoff (no blending, no sort-order dependency) - much safer here.
                    if (mat.transparencyMode === BABYLON.Material.MATERIAL_ALPHABLEND || mat.alpha < 1) {
                        mat.transparencyMode = BABYLON.Material.MATERIAL_ALPHATEST;
                        if (mat.alphaCutOff !== undefined) mat.alphaCutOff = 0.4;
                        mat.alpha = 1;
                    }
                });
            }
            m.alwaysSelectAsActiveMesh = true;
        });

        function computeWorldBounds() {
            let min = null, max = null;
            meshList.forEach(m => {
                m.computeWorldMatrix(true);
                const info = m.getBoundingInfo();
                const bMin = info.boundingBox.minimumWorld, bMax = info.boundingBox.maximumWorld;
                min = min ? BABYLON.Vector3.Minimize(min, bMin) : bMin.clone();
                max = max ? BABYLON.Vector3.Maximize(max, bMax) : bMax.clone();
            });
            return { min, max };
        }

        // Auto-scale/reposition so it's roughly the same size as the other characters, feet on the ground
        if (meshList.length > 0) {
            const bounds = computeWorldBounds();
            const rawHeight = bounds.max.y - bounds.min.y;
            if (rawHeight > 0.01) {
                const targetHeight = 1.9; // roughly matches the procedural characters' head-to-feet height
                const scaleFactor = targetHeight / rawHeight;
                result.meshes.forEach(m => { if (m.parent === root) m.scaling.scaleInPlace(scaleFactor); });
                const rescaledBounds = computeWorldBounds();
                result.meshes.forEach(m => { if (m.parent === root) m.position.y -= rescaledBounds.min.y; });
            }
        }

        const walkAnim = result.animationGroups.find(g => /walk/i.test(g.name)) || result.animationGroups[0] || null;
        if (walkAnim) walkAnim.stop();
        // Best-effort search for any baked-in gesture/attack animation - most single-clip exports won't have one,
        // in which case animateCharacter() falls back to a procedural lean/flourish instead.
        const gestureAnims = {
            punch: result.animationGroups.find(g => /punch|attack|melee|slash|hit/i.test(g.name)) || null,
            raise: result.animationGroups.find(g => /cast|magic|raise|spell|throw|skill/i.test(g.name)) || null
        };
        Object.values(gestureAnims).forEach(g => { if (g) g.stop(); });

        root.metadata = { isGLB: true, walkAnim, gestureAnims, activeGestureAnim: null, gestureState: null, charIndex };
        createFloatingHPBar(root); // create once here; reused across every future selection of this character
        root.setEnabled(false);
        const template = { root, walkAnim, gestureAnims };
        glbTemplates[filename] = template;
        return template;
    }).catch(err => {
        console.warn(filename + ' failed to load - falling back to a procedural character instead.', err);
        glbTemplates[filename] = false; // false = "tried and failed", distinct from undefined = "not tried yet"
        return null;
    });
    return glbLoadPromises[filename];
}
loadGLBCharacter('Blacksmith_walk.glb', 4); // kick off the loads early so they're likely ready by the time the player picks them
loadGLBCharacter('nerd_walk.glb', 5);

function buildCharacterModel(charIndex) {
    const character = characters[charIndex]; const root = new BABYLON.TransformNode('hero', scene);
    const bodyMat = makeStandardMaterial('bodyMat', hexToColor3(character.color)); const armorMat = makeStandardMaterial('armorMat', hexToColor3(character.color).scale(0.55));
    const shadowCasters = [];
    function buildLimbPivot(x, y, length) { const pivot = new BABYLON.TransformNode('limbPivot', scene); pivot.parent = root; pivot.position.set(x, y, 0); const mesh = BABYLON.MeshBuilder.CreateCylinder('limb', { height: length, diameterTop: 0.2, diameterBottom: 0.2 }, scene); mesh.position.y = -length / 2; mesh.material = bodyMat; mesh.parent = pivot; shadowCasters.push(mesh); return pivot; }
    const HIP_Y = 0.9; const leftLegPivot = buildLimbPivot(-0.2, HIP_Y, 0.9); const rightLegPivot = buildLimbPivot(0.2, HIP_Y, 0.9);
    const torso = BABYLON.MeshBuilder.CreateBox('torso', { width: 0.62, height: 0.7, depth: 0.36 }, scene); torso.position.y = HIP_Y + 0.35; torso.material = armorMat; torso.parent = root; shadowCasters.push(torso);
    const SHOULDER_Y = torso.position.y + 0.3; const leftArmPivot = buildLimbPivot(-0.4, SHOULDER_Y, 0.6); const rightArmPivot = buildLimbPivot(0.4, SHOULDER_Y, 0.6);
    attachWeapon(rightArmPivot, leftArmPivot, character.weapon, shadowCasters);
    const head = BABYLON.MeshBuilder.CreateSphere('head', { diameter: 0.46 }, scene); head.position.y = torso.position.y + 0.58; head.material = bodyMat; head.parent = root; shadowCasters.push(head);
    shadowCasters.forEach(m => { shadowGenerator.addShadowCaster(m); m.receiveShadows = true; });
    root.metadata = { leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot, walkCycle: 0, isMoving: false, gestureState: null, charIndex: charIndex };
    createFloatingHPBar(root); return root;
}

function releasePlayerMesh(mesh) {
    if (!mesh) return;
    if (mesh.metadata && mesh.metadata.isGLB) {
        mesh.setEnabled(false);
        if (mesh.metadata.walkAnim) mesh.metadata.walkAnim.stop();
        if (mesh.metadata.activeGestureAnim) { mesh.metadata.activeGestureAnim.stop(); mesh.metadata.activeGestureAnim = null; }
        mesh.rotation.x = 0;
    } else {
        mesh.dispose();
    }
}

function loadCharacter(index) {
    const character = characters[index];
    if (character.isGLB) {
        loadGLBCharacter(character.glbFile, index).then(template => {
            if (!template) { alert(character.name + " model failed to load (check /objects/" + character.glbFile + ") - staying on your current character."); return; }
            let oldPos = getSpawnPoint(); let oldRotY = 0; if (playerMesh) { oldPos = playerMesh.position.clone(); oldRotY = playerMesh.rotation.y; }
            releasePlayerMesh(playerMesh);
            playerMesh = template.root;
            playerMesh.setEnabled(true);
            playerMesh.position.copyFrom(oldPos);
            playerMesh.rotation.x = 0;
            playerMesh.rotation.y = oldRotY;
            playerMesh.metadata.gestureState = null;
            playerMesh.metadata.activeGestureAnim = null;
            activeCharIndex = index; updateFloatingHPBar(playerMesh, playerHP);
            document.querySelectorAll('.char-btn').forEach(btn => btn.classList.remove('active')); document.querySelector(`.char-btn[data-char="${index}"]`).classList.add('active');
        });
        return;
    }
    let oldPos = getSpawnPoint(); let oldRotY = 0; if (playerMesh) { oldPos = playerMesh.position.clone(); oldRotY = playerMesh.rotation.y; }
    releasePlayerMesh(playerMesh);
    playerMesh = buildCharacterModel(index); playerMesh.position.copyFrom(oldPos); playerMesh.rotation.y = oldRotY; activeCharIndex = index; updateFloatingHPBar(playerMesh, playerHP);
    document.querySelectorAll('.char-btn').forEach(btn => btn.classList.remove('active')); document.querySelector(`.char-btn[data-char="${index}"]`).classList.add('active');
}
loadCharacter(0); // synchronous placeholder so playerMesh exists immediately for camera/render setup
playerMesh.rotation.y = Math.atan2(spawnDirX, spawnDirZ); // face away from the portal, looking down the mountain
loadCharacter(5); // then swap to Nerd as the default starting character (async since it's a GLB character)

// --- AUDIO SYSTEM ---
let audioCtx = null;
function ensureAudio() { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); }
document.body.addEventListener('pointerdown', ensureAudio, { once: true });
function playTone({ freq, freqEnd = null, duration = 0.2, type = 'sine', volume = 0.25 }) {
    if (!audioCtx) return; const osc = audioCtx.createOscillator(); const gain = audioCtx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, audioCtx.currentTime); if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, audioCtx.currentTime + duration);
    gain.gain.setValueAtTime(volume, audioCtx.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain); gain.connect(audioCtx.destination); osc.start(); osc.stop(audioCtx.currentTime + duration);
}
function playNoise({ duration = 0.15, volume = 0.3, filterFreq = 800 }) {
    if (!audioCtx) return; const bufferSize = Math.max(1, Math.floor(audioCtx.sampleRate * duration));
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate); const data = buffer.getChannelData(0); for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const noise = audioCtx.createBufferSource(); noise.buffer = buffer; const filter = audioCtx.createBiquadFilter(); filter.frequency.value = filterFreq;
    const gain = audioCtx.createGain(); gain.gain.setValueAtTime(volume, audioCtx.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    noise.connect(filter); filter.connect(gain); gain.connect(audioCtx.destination); noise.start();
}
function playJumpSound() { playTone({ freq: 260, freqEnd: 620, duration: 0.22 }); } function playThrowSound() { playTone({ freq: 700, freqEnd: 180, duration: 0.15 }); }
function playAoeSound() { playTone({ freq: 120, freqEnd: 60, duration: 0.4 }); } function playImpactSound() { playNoise({ duration: 0.15, volume: 0.3, filterFreq: 800 }); }

const cooldowns = { 1: { duration: 3, active: false }, 2: { duration: 5, active: false }, 3: { duration: 6, active: false }, 4: { duration: 12, active: false } };
function triggerCooldown(id) {
    if (cooldowns[id].active) return false; cooldowns[id].active = true;
    const overlay = document.getElementById(`cd-${id}`); let timeLeft = cooldowns[id].duration;
    overlay.style.display = 'flex'; overlay.innerText = timeLeft;
    const interval = setInterval(() => { timeLeft--; if (timeLeft <= 0) { clearInterval(interval); cooldowns[id].active = false; overlay.style.display = 'none'; } else overlay.innerText = timeLeft; }, 1000); return true;
}
const MAX_MANA = 100; const JUMP_COST = MAX_MANA / 4; const MANA_REGEN_PER_SEC = ((MAX_MANA / 4) / 30) * 2; // regen rate doubled for more frequent jumping
let mana = MAX_MANA; let velocityY = 0; let isJumping = false;
const manaFillEl = document.getElementById('mana-fill');
function updateManaUI() { manaFillEl.style.height = Math.max(0, Math.min(100, (mana / MAX_MANA) * 100)) + '%'; document.getElementById('btn-jump').classList.toggle('no-mana', mana < JUMP_COST - 0.001); }
function tryJump() { if (editMode || isJumping || mana < JUMP_COST - 0.001) return; mana -= JUMP_COST; updateManaUI(); velocityY = JUMP_FORCE; isJumping = true; playJumpSound(); }

// --- 5. VISUAL EFFECTS & SKILLS ---
const visualEffects = [];
function getCameraForwardVector() { const forward = camera.getDirection(BABYLON.Vector3.Forward()); forward.y = 0; return forward.normalize(); }
function startGesture(type, duration) {
    playerMesh.metadata.gestureState = { type, startTime: performance.now() / 1000, duration };
    broadcastToAll({ type: 'GESTURE', peerId: peer.id, gType: type, gDuration: duration });
}

function fireStun() {
    if (editMode || !triggerCooldown(1)) return; const aimDir = getCameraForwardVector(); playerMesh.rotation.y = Math.atan2(aimDir.x, aimDir.z); startGesture('punch', 0.5); playThrowSound();
    const projectile = BABYLON.MeshBuilder.CreateIcoSphere('proj', { radius: 0.5, subdivisions: 1 }, scene);
    projectile.material = makeUnlitMaterial('projMat', hexToColor3(characters[activeCharIndex].color)); projectile.position.copyFrom(playerMesh.position); projectile.position.y += 1.3;
    const dx = aimDir.x * 0.6; const dz = aimDir.z * 0.6;
    visualEffects.push({
        mesh: projectile, life: 0, maxLife: 40,
        update: function () {
            this.life++;
            if (this.life < 30) {
                this.mesh.position.x += dx; this.mesh.position.z += dz;
                for (const obj of destructibles) {
                    const objX = obj.node.position.x + (obj.offsetX || 0); const objZ = obj.node.position.z + (obj.offsetZ || 0);
                    if (Math.sqrt(Math.pow(this.mesh.position.x - objX, 2) + Math.pow(this.mesh.position.z - objZ, 2)) < obj.radius + 0.5) { damageDestructible(obj, 1); this.life = 30; break; }
                }
                for (const [id, rPlayer] of remotePlayers.entries()) {
                    if (rPlayer.mesh && rPlayer.mesh.isEnabled() && BABYLON.Vector3.Distance(this.mesh.position, rPlayer.mesh.position) < 1.5) {
                        sendDirectMessage(id, { type: 'HIT', damage: 1 }); this.life = 30; break;
                    }
                }
                for (const monster of monsters) {
                    if (Math.sqrt(Math.pow(this.mesh.position.x - monster.root.position.x, 2) + Math.pow(this.mesh.position.z - monster.root.position.z, 2)) < 1.5) { damageMonster(monster, 1); this.life = 30; break; }
                }
            } else { this.mesh.scaling.scaleInPlace(1.1); this.mesh.material.alpha -= 0.1; } return this.life >= this.maxLife;
        }
    });
}

function fireAoE() {
    if (editMode || !triggerCooldown(2)) return; const aimDir = getCameraForwardVector(); playerMesh.rotation.y = Math.atan2(aimDir.x, aimDir.z); startGesture('raise', 0.8); playAoeSound();
    const ring = BABYLON.MeshBuilder.CreateTorus('ring', { diameter: 2, thickness: 0.4, tessellation: 32 }, scene);
    ring.material = makeUnlitMaterial('ringMat', hexToColor3(characters[activeCharIndex].color), 1); ring.position.copyFrom(playerMesh.position); ring.position.y += 0.5;
    let ringScale = 1; let hitObjects = new Set(); 
    visualEffects.push({
        mesh: ring, life: 0, maxLife: 30,
        update: function () {
            this.life++; ringScale += 0.3; this.mesh.scaling.set(ringScale, ringScale, ringScale); this.mesh.material.alpha -= 0.03;
            for (const obj of destructibles) {
                if (!hitObjects.has(obj)) {
                    const objX = obj.node.position.x + (obj.offsetX || 0); const objZ = obj.node.position.z + (obj.offsetZ || 0);
                    if (Math.sqrt(Math.pow(ring.position.x - objX, 2) + Math.pow(ring.position.z - objZ, 2)) < ringScale * 1.0 + obj.radius) { damageDestructible(obj, 2); hitObjects.add(obj); }
                }
            }
            for (const monster of [...monsters]) {
                if (!hitObjects.has(monster) && Math.sqrt(Math.pow(ring.position.x - monster.root.position.x, 2) + Math.pow(ring.position.z - monster.root.position.z, 2)) < ringScale * 1.0 + 1) {
                    damageMonster(monster, 2); hitObjects.add(monster);
                }
            }
            if (this.life === 15) {
                for (const [id, rPlayer] of remotePlayers.entries()) {
                    if (rPlayer.mesh && rPlayer.mesh.isEnabled() && BABYLON.Vector3.Distance(ring.position, rPlayer.mesh.position) < ringScale * 1.5) {
                        sendDirectMessage(id, { type: 'HIT', damage: 2 });
                    }
                }
            }
            return this.life >= this.maxLife;
        }
    });
}
function fireUnique() { if (!editMode && triggerCooldown(3)) { startGesture('raise', 0.5); } }
function fireEnhance() {
    if (editMode || !triggerCooldown(4)) return; const aimDir = getCameraForwardVector(); playerMesh.rotation.y = Math.atan2(aimDir.x, aimDir.z); startGesture('raise', 2.0); playAoeSound();
    const aura = BABYLON.MeshBuilder.CreateSphere('aura', { diameter: 3, segments: 16 }, scene); aura.material = makeUnlitMaterial('auraMat', hexToColor3(characters[activeCharIndex].color), 0.7); aura.position.copyFrom(playerMesh.position); aura.position.y += 1.5;
    visualEffects.push({
        mesh: aura, life: 0, maxLife: 60,
        update: function () {
            this.life++; this.mesh.scaling.scaleInPlace(1.05); this.mesh.material.alpha -= 0.01;
            if (this.life === 20) {
                for (const [id, rPlayer] of remotePlayers.entries()) {
                    if (rPlayer.mesh && rPlayer.mesh.isEnabled() && BABYLON.Vector3.Distance(this.mesh.position, rPlayer.mesh.position) < 6) {
                        sendDirectMessage(id, { type: 'HIT', damage: 3 });
                    }
                }
                for (const monster of [...monsters]) {
                    if (BABYLON.Vector3.Distance(this.mesh.position, monster.root.position) < 6) damageMonster(monster, 3);
                }
            }
            return this.life >= this.maxLife;
        }
    });
}

// --- 6. POINTER CONTROLS ---
const joystickZone = document.getElementById('joystick-zone'); const joystickStick = document.getElementById('joystick-stick');
let isDraggingJoystick = false; let moveVector = { x: 0, y: 0 }; let joystickTouchId = null;
let cameraAngleH = 0; let cameraAngleV = 0.5; let isRotatingCamera = false; let cameraTouchId = null; let lastTouchX = 0, lastTouchY = 0;
canvas.addEventListener('pointerdown', (e) => { if (editMode || (e.pointerType === 'mouse' && e.button !== 0)) return; cameraTouchId = e.pointerId; lastTouchX = e.clientX; lastTouchY = e.clientY; isRotatingCamera = true; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { if (isRotatingCamera && e.pointerId === cameraTouchId) { cameraAngleH -= (e.clientX - lastTouchX) * 0.008; cameraAngleV += (e.clientY - lastTouchY) * 0.008; cameraAngleV = Math.max(0.1, Math.min(Math.PI / 2.2, cameraAngleV)); lastTouchX = e.clientX; lastTouchY = e.clientY; } });
const endCamera = (e) => { if (e.pointerId === cameraTouchId) { isRotatingCamera = false; cameraTouchId = null; canvas.releasePointerCapture(e.pointerId); } };
canvas.addEventListener('pointerup', endCamera); canvas.addEventListener('pointercancel', endCamera);
joystickZone.addEventListener('pointerdown', (e) => { if (editMode) return; joystickTouchId = e.pointerId; isDraggingJoystick = true; joystickZone.setPointerCapture(e.pointerId); updateJoystick(e); });
joystickZone.addEventListener('pointermove', (e) => { if (isDraggingJoystick && e.pointerId === joystickTouchId) updateJoystick(e); });
const endJoystick = (e) => { if (e.pointerId === joystickTouchId) { isDraggingJoystick = false; joystickTouchId = null; joystickStick.style.transform = `translate(-50%, -50%)`; moveVector = { x: 0, y: 0 }; joystickZone.releasePointerCapture(e.pointerId); } };
joystickZone.addEventListener('pointerup', endJoystick); joystickZone.addEventListener('pointercancel', endJoystick);
function updateJoystick(e) {
    const rect = joystickZone.getBoundingClientRect(); const radius = rect.width / 2;
    let deltaX = e.clientX - (rect.left + radius); let deltaY = e.clientY - (rect.top + radius);
    const distance = Math.min(Math.sqrt(deltaX * deltaX + deltaY * deltaY), radius); const angle = Math.atan2(deltaY, deltaX);
    const stickX = Math.cos(angle) * distance; const stickY = Math.sin(angle) * distance;
    joystickStick.style.transform = `translate(calc(-50% + ${stickX}px), calc(-50% + ${stickY}px))`; moveVector.x = stickX / radius; moveVector.y = stickY / radius;
}
document.querySelectorAll('.char-btn').forEach(btn => btn.addEventListener('pointerdown', (e) => { if (!editMode) { loadCharacter(parseInt(e.target.getAttribute('data-char'))); settingsPanel.classList.add('panel-hidden'); } }));
document.getElementById('btn-skill1').addEventListener('pointerdown', fireStun); document.getElementById('btn-skill2').addEventListener('pointerdown', fireAoE);
document.getElementById('btn-skill3').addEventListener('pointerdown', fireUnique); document.getElementById('btn-skill4').addEventListener('pointerdown', fireEnhance);
document.getElementById('btn-jump').addEventListener('pointerdown', tryJump);

// --- 7. SCALABLE MULTIPLAYER (UP TO 100 PLAYERS STAR RELAY) ---
let peer = null;
const MAX_PLAYERS = 100;

function initPeerJS() {
    const randomId = 'hero-' + Math.floor(1000 + Math.random() * 9000);
    peer = new Peer(randomId, {
        config: {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' },
                // TURN relay fallback - needed for mobile/cellular connections behind carrier-grade NAT,
                // where STUN alone can't establish a direct peer connection. This is a free/shared public
                // TURN server (openrelay.metered.ca) meant for testing; for production reliability at scale,
                // swap in your own TURN credentials (Metered, Twilio, or a self-hosted coturn instance).
                { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
                { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
                { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
            ]
        }
    });
    peer.on('open', (id) => document.getElementById('my-peer-id').innerText = id);
    peer.on('error', (err) => {
        console.warn('PeerJS error:', err.type, err);
        const statusEl = document.getElementById('connection-status');
        if (err.type === 'peer-unavailable') { statusEl.innerText = 'Host ID not found. Check the ID and try again.'; }
        else if (err.type === 'network' || err.type === 'server-error') { statusEl.innerText = 'Connection issue - retrying...'; setTimeout(() => { if (peer.disconnected) peer.reconnect(); }, 2000); }
        else { statusEl.innerText = 'Connection error: ' + err.type; }
    });
    peer.on('disconnected', () => { console.warn('PeerJS disconnected from signaling server, attempting reconnect...'); setTimeout(() => peer.reconnect(), 1500); });
    peer.on('connection', (conn) => {
        if (remotePlayers.size >= MAX_PLAYERS) {
            conn.on('open', () => { conn.send({ type: 'DECLINE' }); conn.close(); });
            return;
        }
        document.getElementById('requester-id').innerText = conn.peer;
        const modal = document.getElementById('join-request-modal'); modal.classList.remove('modal-hidden');
        document.getElementById('btn-accept-join').onclick = () => { modal.classList.add('modal-hidden'); setupServerConnection(conn); conn.send({ type: 'ACCEPT' }); };
        document.getElementById('btn-decline-join').onclick = () => { modal.classList.add('modal-hidden'); conn.send({ type: 'DECLINE' }); conn.close(); };
    });
}
initPeerJS();

document.getElementById('btn-connect').addEventListener('click', () => {
    const targetId = document.getElementById('target-peer-id').value.trim(); if (!targetId) return alert('Please enter a host user ID!');
    const statusEl = document.getElementById('connection-status');
    statusEl.innerText = "Requesting host approval...";
    const conn = peer.connect(targetId, { reliable: true });
    setupClientConnection(conn);

    const connectTimeout = setTimeout(() => {
        if (!conn.open) { statusEl.innerText = "Connection timed out. Check the ID, your network, and try again."; conn.close(); }
    }, 15000); // mobile/cellular NAT traversal can be slow - give it a real window before giving up
    conn.on('open', () => clearTimeout(connectTimeout));
    conn.on('error', () => clearTimeout(connectTimeout));
});

function broadcastToAll(data, excludePeerId = null) {
    for (const [id, r] of remotePlayers.entries()) {
        if (r.isDirect && r.conn && r.conn.open && id !== excludePeerId) r.conn.send(data);
    }
}

function sendDirectMessage(peerId, data) {
    const r = remotePlayers.get(peerId);
    if (r && r.isDirect && r.conn && r.conn.open) {
        r.conn.send(data);
    } else {
        for (const [id, directPeer] of remotePlayers.entries()) {
            if (directPeer.isDirect && directPeer.conn && directPeer.conn.open) {
                directPeer.conn.send({ type: 'FORWARD', target: peerId, payload: data });
                break;
            }
        }
    }
}

function buildRemoteCharacterModel(charIndex) {
    const character = characters[charIndex];
    if (character && character.isGLB) {
        const template = glbTemplates[character.glbFile];
        if (template && template.root) {
            const clone = template.root.clone('remoteGLB_' + charIndex + '_' + Date.now() + '_' + Math.floor(Math.random() * 10000));
            clone.setEnabled(true);
            const walkAnim = cloneWalkAnimForInstance(template.walkAnim, clone);
            clone.metadata = { isGLB: true, walkAnim, gestureAnims: {}, activeGestureAnim: null, gestureState: null, charIndex };
            createFloatingHPBar(clone);
            return clone;
        }
        // GLB not loaded yet (rare - only if a connection lands before preload finishes) - use a procedural stand-in for now
    }
    return buildCharacterModel(charIndex);
}

function setupServerConnection(conn) {
    remotePlayers.set(conn.peer, { conn: conn, mesh: null, isDirect: true });
    
    conn.on('data', (data) => {
        if (data.type === 'FORWARD') {
            const targetPeer = remotePlayers.get(data.target);
            if (targetPeer && targetPeer.isDirect && targetPeer.conn && targetPeer.conn.open) {
                targetPeer.conn.send(data.payload);
            }
        }
        else if (data.type === 'POS') {
            let r = remotePlayers.get(conn.peer);
            if (!r.mesh || r.mesh.metadata.charIndex !== data.charIndex) {
                if (r.mesh) r.mesh.dispose();
                r.mesh = buildRemoteCharacterModel(data.charIndex);
                r.mesh.position.set(data.x, data.y, data.z); // snap once on first spawn/character-swap, interpolate after
            }
            r.targetPos = { x: data.x, y: data.y, z: data.z };
            r.targetRotY = data.rotY;
            r.mesh.metadata.isMoving = data.isMoving;
            r.mesh.metadata.houseId = data.houseId;
            updateFloatingHPBar(r.mesh, data.hp);

            for (const [otherId, otherData] of remotePlayers.entries()) {
                if (otherId !== conn.peer && otherData.isDirect && otherData.conn && otherData.conn.open) {
                    otherData.conn.send({ type: 'REMOTE_POS', peerId: conn.peer, ...data });
                }
            }
        } else if (data.type === 'GESTURE') {
            let r = remotePlayers.get(conn.peer);
            if (r && r.mesh) r.mesh.metadata.gestureState = { type: data.gType, startTime: performance.now() / 1000, duration: data.gDuration };
            broadcastToAll({ type: 'GESTURE', peerId: conn.peer, gType: data.gType, gDuration: data.gDuration }, conn.peer);
        } else if (data.type === 'HIT_OBJ') {
            const obj = destructibles.find(d => d.id === data.id); if(obj) damageDestructible(obj, data.damage, true, conn.peer);
        } else if (data.type === 'ITEM_PICKUP') {
            const it = items.find(i => i.id === data.id); if(it) { it.active = false; it.mesh.setEnabled(false); broadcastToAll(data, conn.peer); }
        } else if (data.type === 'HIT') {
            takeDamage(data.damage);
        }
    });
    
    conn.on('close', () => {
        let r = remotePlayers.get(conn.peer);
        if (r && r.mesh) r.mesh.dispose();
        remotePlayers.delete(conn.peer);
        broadcastToAll({ type: 'PLAYER_DISCONNECT', peerId: conn.peer });
    });
}

function setupClientConnection(conn) {
    remotePlayers.set(conn.peer, { conn: conn, mesh: null, isDirect: true });
    
    conn.on('open', () => document.getElementById('connection-status').innerText = "Connected! Awaiting response...");
    conn.on('data', (data) => {
        if (data.type === 'ACCEPT') document.getElementById('connection-status').innerText = "Host accepted! Entering world...";
        else if (data.type === 'DECLINE') { document.getElementById('connection-status').innerText = "Declined."; alert("Host declined your request or lobby is full."); } 
        else if (data.type === 'REMOTE_POS' || data.type === 'POS') {
            const pId = data.peerId || conn.peer;
            let r = remotePlayers.get(pId);
            
            if (!r) { r = { conn: null, mesh: null, isDirect: false }; remotePlayers.set(pId, r); }
            if (!r.mesh || r.mesh.metadata.charIndex !== data.charIndex) {
                if (r.mesh) r.mesh.dispose();
                r.mesh = buildRemoteCharacterModel(data.charIndex);
                r.mesh.position.set(data.x, data.y, data.z); // snap once on first spawn/character-swap, interpolate after
            }
            r.targetPos = { x: data.x, y: data.y, z: data.z };
            r.targetRotY = data.rotY;
            r.mesh.metadata.isMoving = data.isMoving;
            r.mesh.metadata.houseId = data.houseId;
            updateFloatingHPBar(r.mesh, data.hp);
        } else if (data.type === 'PLAYER_DISCONNECT') {
            let r = remotePlayers.get(data.peerId);
            if (r && r.mesh) r.mesh.dispose();
            remotePlayers.delete(data.peerId);
        } else if (data.type === 'GESTURE') {
            const r = remotePlayers.get(data.peerId || conn.peer);
            if (r && r.mesh) r.mesh.metadata.gestureState = { type: data.gType, startTime: performance.now() / 1000, duration: data.gDuration };
        } else if (data.type === 'HIT') { takeDamage(data.damage); }
        else if (data.type === 'HIT_OBJ') { const obj = destructibles.find(d => d.id === data.id); if(obj) damageDestructible(obj, data.damage, false); }
        else if (data.type === 'ITEM_PICKUP') { const it = items.find(i => i.id === data.id); if(it) { it.active = false; it.mesh.setEnabled(false); } }
    });
    
    conn.on('close', () => {
        document.getElementById('connection-status').innerText = "Disconnected.";
        for (const [id, r] of remotePlayers.entries()) { if (r.mesh) r.mesh.dispose(); }
        remotePlayers.clear();
    });
}

setInterval(() => {
    if (playerMesh) {
        const payload = {
            type: 'POS', x: playerMesh.position.x, y: playerMesh.position.y, z: playerMesh.position.z, rotY: playerMesh.rotation.y,
            isMoving: (moveVector.x !== 0 || moveVector.y !== 0), charIndex: activeCharIndex, hp: playerHP, houseId: localHouseId
        };
        for (const [id, r] of remotePlayers.entries()) {
            if (r.isDirect && r.conn && r.conn.open) r.conn.send(payload);
        }
    }
}, 50);

// --- 8. EDIT MODE, SETTINGS PANEL, GRAPHICS/FPS OPTIONS, MINIMAP ---
let editMode = false;
const settingsBtn = document.getElementById('btn-settings'); const editDoneBtn = document.getElementById('btn-edit-done'); const editHint = document.getElementById('edit-hint');
const settingsPanel = document.getElementById('settings-panel');
function makeDraggable(el) {
    let dragging = false; let startX = 0, startY = 0, origLeft = 0, origTop = 0;
    el.addEventListener('pointerdown', (e) => { if (!editMode) return; dragging = true; el.setPointerCapture(e.pointerId); const rect = el.getBoundingClientRect(); origLeft = rect.left; origTop = rect.top; startX = e.clientX; startY = e.clientY; e.stopPropagation(); });
    el.addEventListener('pointermove', (e) => { if (!dragging) return; el.style.left = (origLeft + (e.clientX - startX)) + 'px'; el.style.top = (origTop + (e.clientY - startY)) + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto'; });
    el.addEventListener('pointerup', () => dragging = false);
}
[document.getElementById('joystick-zone'), document.getElementById('jump-zone'), document.getElementById('action-zone'), document.getElementById('hud-hp-container'), document.getElementById('minimap-container')].forEach(makeDraggable);

// Gear icon now toggles the settings panel (graphics/fps/edit-layout/multiplayer ID), hidden by default
settingsBtn.addEventListener('click', () => { settingsPanel.classList.toggle('panel-hidden'); });

// Edit Layout is now triggered from inside the settings panel
document.getElementById('btn-edit-layout').addEventListener('click', () => {
    settingsPanel.classList.add('panel-hidden');
    editMode = true; document.body.classList.add('edit-mode'); settingsBtn.style.display = 'none'; editDoneBtn.style.display = 'block'; editHint.style.display = 'block';
});
editDoneBtn.addEventListener('click', () => { editMode = false; document.body.classList.remove('edit-mode'); editDoneBtn.style.display = 'none'; editHint.style.display = 'none'; settingsBtn.style.display = 'block'; });

// --- GRAPHICS QUALITY (Low/Med/High) ---
const FIXED_RENDER_DISTANCE = 60; // kept the same at every quality level - only clarity/detail should change, not draw distance
const QUALITY_PRESETS = {
    low: { renderDistance: FIXED_RENDER_DISTANCE, hardwareScale: 1.6, shadows: false },
    med: { renderDistance: FIXED_RENDER_DISTANCE, hardwareScale: 1.15, shadows: true },
    high: { renderDistance: FIXED_RENDER_DISTANCE, hardwareScale: 1.0, shadows: true }
};
function applyGraphicsQuality(quality) {
    const preset = QUALITY_PRESETS[quality]; if (!preset) return;
    RENDER_DISTANCE = preset.renderDistance;
    engine.setHardwareScalingLevel(preset.hardwareScale);
    scene.shadowsEnabled = preset.shadows;
    document.querySelectorAll('.quality-btn').forEach(b => b.classList.toggle('active', b.dataset.quality === quality));
}
document.querySelectorAll('.quality-btn').forEach(btn => btn.addEventListener('pointerdown', () => applyGraphicsQuality(btn.dataset.quality)));
applyGraphicsQuality('low'); // start conservative - low-end/unknown devices get a safe default; the player can raise it in settings once running

// --- FRAME RATE (30/60/120) ---
let targetFPS = 30; // start conservative alongside Low graphics; the player can raise it once the game is confirmed stable
document.querySelectorAll('.fps-btn').forEach(btn => btn.addEventListener('pointerdown', () => {
    targetFPS = parseInt(btn.dataset.fps, 10);
    document.querySelectorAll('.fps-btn').forEach(b => b.classList.toggle('active', b === btn));
}));

// --- MOBILE PERF: periodic distance culling (not every frame, to keep the JS side cheap too) ---
let gameReadyTimestamp = 0; // set once gameplay actually starts (see checkGameReady below)
const CULLING_WARMUP_START_RADIUS = 20; // very tight for the first frames after loading finishes
const CULLING_WARMUP_DURATION = 8; // seconds to smoothly widen back out to the full render distance
function getEffectiveRenderDistance() {
    if (!gameReadyTimestamp) return CULLING_WARMUP_START_RADIUS;
    const elapsed = (performance.now() - gameReadyTimestamp) / 1000;
    if (elapsed >= CULLING_WARMUP_DURATION) return RENDER_DISTANCE;
    const t = elapsed / CULLING_WARMUP_DURATION;
    const eased = t * t * (3 - 2 * t); // smoothstep - gentle ramp, no sudden jump
    return CULLING_WARMUP_START_RADIUS + (RENDER_DISTANCE - CULLING_WARMUP_START_RADIUS) * eased;
}

function updateCulling() {
    if (!playerMesh) return;
    const px = playerMesh.position.x, pz = playerMesh.position.z;
    const effectiveDistance = getEffectiveRenderDistance();
    const rd2 = effectiveDistance * effectiveDistance;
    for (const t of cullTargets) {
        const dx = t.x - px, dz = t.z - pz;
        const visible = (dx * dx + dz * dz) < rd2;
        if (t.node.isEnabled() !== visible) t.node.setEnabled(visible);
    }
}
setInterval(updateCulling, 350);

// --- MINIMAP: static base map drawn once, small size dots redrawn on interval, tap to enlarge ---
const minimapContainer = document.getElementById('minimap-container');
const minimapCanvas = document.getElementById('minimap-canvas');
const mmCtx = minimapCanvas.getContext('2d');
const MM_RES = minimapCanvas.width;
function worldToMap(x, z) { return { mx: (x / worldSize + 0.5) * MM_RES, mz: (z / worldSize + 0.5) * MM_RES }; }

let minimapBase = null;
function buildMinimapBase() {
    const off = document.createElement('canvas'); off.width = MM_RES; off.height = MM_RES;
    const octx = off.getContext('2d');
    octx.fillStyle = '#2b3a1f'; octx.fillRect(0, 0, MM_RES, MM_RES);

    octx.fillStyle = 'rgba(190,190,198,0.85)';
    mountainPeaks.forEach(p => { const { mx, mz } = worldToMap(p.x, p.z); const r = (p.r / worldSize) * MM_RES; octx.beginPath(); octx.arc(mx, mz, r, 0, Math.PI * 2); octx.fill(); });

    octx.strokeStyle = 'rgba(60,110,190,0.85)'; octx.lineWidth = (28 / worldSize) * MM_RES;
    const a = worldToMap(-worldSize, -worldSize); const b = worldToMap(worldSize, worldSize);
    octx.beginPath(); octx.moveTo(a.mx, a.mz); octx.lineTo(b.mx, b.mz); octx.stroke();

    destructibles.forEach(d => {
        const p = d.node.position; const { mx, mz } = worldToMap(p.x, p.z);
        if (String(d.id).startsWith('h_')) { octx.fillStyle = '#c99a4a'; octx.fillRect(mx - 2, mz - 2, 4, 4); }
        else { octx.fillStyle = d.mat === stoneMat ? '#8a8a8a' : '#1f5c1f'; octx.beginPath(); octx.arc(mx, mz, 1.6, 0, Math.PI * 2); octx.fill(); }
    });

    const st = worldToMap(STADIUM_CENTER.x, STADIUM_CENTER.z); const sr = (STADIUM_OUTER_RADIUS / worldSize) * MM_RES;
    octx.strokeStyle = '#ffd700'; octx.lineWidth = 2; octx.beginPath(); octx.arc(st.mx, st.mz, sr, 0, Math.PI * 2); octx.stroke();

    octx.strokeStyle = 'rgba(255,255,255,0.4)'; octx.lineWidth = 2; octx.strokeRect(1, 1, MM_RES - 2, MM_RES - 2);
    minimapBase = off;
}

function drawMinimap() {
    if (!minimapBase || !playerMesh) return;
    mmCtx.clearRect(0, 0, MM_RES, MM_RES);
    mmCtx.drawImage(minimapBase, 0, 0);

    mmCtx.fillStyle = '#ff3333';
    for (const [id, r] of remotePlayers.entries()) {
        if (r.mesh && r.mesh.isEnabled()) { const rp = worldToMap(r.mesh.position.x, r.mesh.position.z); mmCtx.beginPath(); mmCtx.arc(rp.mx, rp.mz, 3, 0, Math.PI * 2); mmCtx.fill(); }
    }

    const p = worldToMap(playerMesh.position.x, playerMesh.position.z);
    mmCtx.fillStyle = '#00e5ff'; mmCtx.beginPath(); mmCtx.arc(p.mx, p.mz, 4, 0, Math.PI * 2); mmCtx.fill();
    mmCtx.strokeStyle = '#00e5ff'; mmCtx.lineWidth = 2;
    mmCtx.beginPath(); mmCtx.moveTo(p.mx, p.mz); mmCtx.lineTo(p.mx + Math.sin(playerMesh.rotation.y) * 9, p.mz + Math.cos(playerMesh.rotation.y) * 9); mmCtx.stroke();
}
setInterval(drawMinimap, 200); // not every frame - mobile-friendly

minimapContainer.addEventListener('click', (e) => {
    if (editMode) return;
    e.stopPropagation();
    minimapContainer.classList.toggle('minimap-expanded');
});
document.body.addEventListener('click', () => { if (minimapContainer.classList.contains('minimap-expanded')) minimapContainer.classList.remove('minimap-expanded'); });

// --- 9. RENDER LOOP ---
const speed = 7.5; const camDistance = 8; const CHEST_HEIGHT = 1.3; // speed is in units/second, scaled by delta below (2x slower than before)

function animateCharacter(mesh, isMovingLocal, gestureData, delta) {
    if (!mesh) return;
    if (mesh.metadata && mesh.metadata.isGLB) {
        const anim = mesh.metadata.walkAnim;
        let gestureAnimActive = false;

        if (gestureData) {
            const t = (performance.now() / 1000 - gestureData.startTime) / gestureData.duration;
            if (t >= 1) {
                // Clear the gesture so movement rotation (which is gated on gestureState being null) resumes
                mesh.metadata.gestureState = null;
                if (mesh.metadata.activeGestureAnim) { mesh.metadata.activeGestureAnim.stop(); mesh.metadata.activeGestureAnim = null; }
                mesh.rotation.x = 0;
            } else {
                const matched = mesh.metadata.gestureAnims && mesh.metadata.gestureAnims[gestureData.type];
                if (matched) {
                    // The GLB actually has a matching baked-in animation (attack/cast/etc.) - play that
                    gestureAnimActive = true;
                    if (mesh.metadata.activeGestureAnim !== matched) {
                        if (anim && anim.isPlaying) anim.stop();
                        if (mesh.metadata.activeGestureAnim) mesh.metadata.activeGestureAnim.stop();
                        matched.start(false, 1.0);
                        mesh.metadata.activeGestureAnim = matched;
                    }
                } else {
                    // No dedicated gesture animation in this model - fall back to a procedural windup/throw lean
                    mesh.rotation.x = -Math.sin(t * Math.PI) * 0.45;
                }
            }
        } else if (mesh.rotation.x !== 0) {
            mesh.rotation.x = 0;
        }

        if (anim && !gestureAnimActive) {
            if (isMovingLocal && !anim.isPlaying) anim.start(true);
            else if (!isMovingLocal && anim.isPlaying) anim.stop();
        }
        return;
    }
    if (isMovingLocal) mesh.metadata.walkCycle += 15 * delta; else mesh.metadata.walkCycle = 0;
    let cycle = mesh.metadata.walkCycle;
    let leftArmRot = Math.sin(cycle) * 0.6; let rightArmRot = -Math.sin(cycle) * 0.6; let leftLegRot = -Math.sin(cycle) * 0.6; let rightLegRot = Math.sin(cycle) * 0.6;
    if (gestureData) {
        let t = (performance.now() / 1000 - gestureData.startTime) / gestureData.duration;
        if (t >= 1) mesh.metadata.gestureState = null;
        else { if (gestureData.type === 'punch') rightArmRot = Math.sin(t * Math.PI) * -1.8; else if (gestureData.type === 'raise') { leftArmRot = Math.sin(t * Math.PI) * -2.5; rightArmRot = Math.sin(t * Math.PI) * -2.5; } }
    }
    mesh.metadata.leftArmPivot.rotation.x = leftArmRot; mesh.metadata.rightArmPivot.rotation.x = rightArmRot;
    mesh.metadata.leftLegPivot.rotation.x = leftLegRot; mesh.metadata.rightLegPivot.rotation.x = rightLegRot;
}

scene.registerBeforeRender(() => {
    if (!gameReady) return;
    const delta = frameDeltaSeconds;
    if (mana < MAX_MANA) { mana = Math.min(MAX_MANA, mana + MANA_REGEN_PER_SEC * delta); updateManaUI(); }

    let inHouse = false;
    for(const h of houses) {
        if (Math.sqrt(Math.pow(playerMesh.position.x - h.x, 2) + Math.pow(playerMesh.position.z - h.z, 2)) < h.radius) {
            localHouseId = h.id; h.roofMat.alpha = 0.15; inHouse = true;
        } else { h.roofMat.alpha = 1.0; }
    }
    if(!inHouse) localHouseId = 0;

    for (const [id, rPlayer] of remotePlayers.entries()) {
        if (rPlayer.mesh) {
            const rHouseId = rPlayer.mesh.metadata.houseId || 0;
            rPlayer.mesh.setEnabled(rHouseId === localHouseId);
        }
    }

    items.forEach(item => {
        if(item.active) {
            item.mesh.rotation.y += delta * 1.5;
            item.mesh.position.y = getTerrainHeight(item.x, item.z) + 1.2 + Math.sin(performance.now()/200)*0.2;
            if (BABYLON.Vector3.Distance(playerMesh.position, item.mesh.position) < 1.5) {
                item.active = false; item.mesh.setEnabled(false); playerHP = MAX_HP; updateFloatingHPBar(playerMesh, playerHP);
                playTone({freq: 600, freqEnd: 1200, duration: 0.4});
                broadcastToAll({ type: 'ITEM_PICKUP', id: item.id });
            }
        }
    });

    const feetY = playerMesh.position.y;
    if (moveVector.x !== 0 || moveVector.y !== 0) {
        const dx = moveVector.x; const dy = moveVector.y; 
        const cosA = Math.cos(cameraAngleH); const sinA = Math.sin(cameraAngleH);
        const moveX = dx * cosA + dy * sinA; const moveZ = dx * sinA - dy * cosA;
        const len = Math.sqrt(moveX * moveX + moveZ * moveZ);
        if (len > 0) {
            const normX = moveX / len; const normZ = moveZ / len;
            const currentSpeed = speed * delta * Math.min(1, Math.sqrt(dx * dx + dy * dy));
            let nextX = playerMesh.position.x + normX * currentSpeed; let nextZ = playerMesh.position.z + normZ * currentSpeed;
            
            for (const obj of destructibles) {
                const combinedRadius = obj.radius + PLAYER_RADIUS;
                const objX = obj.node.position.x + (obj.offsetX || 0); const objZ = obj.node.position.z + (obj.offsetZ || 0);
                const dX = nextX - objX; const dZ = nextZ - objZ;
                const dist = Math.sqrt(dX * dX + dZ * dZ);
                if (dist < combinedRadius) {
                    if (obj.hoppable && feetY >= obj.topY - 0.1) continue;
                    const pushRatio = combinedRadius / dist; nextX = objX + dX * pushRatio; nextZ = objZ + dZ * pushRatio;
                }
            }

            // Stadium outer wall collision: solid everywhere except the entrance gap - but only relevant
            // when the player is actually near the stadium already (otherwise this must never touch position)
            const curSwx = playerMesh.position.x - STADIUM_CENTER.x; const curSwz = playerMesh.position.z - STADIUM_CENTER.z;
            const curSwDist = Math.sqrt(curSwx * curSwx + curSwz * curSwz);
            const wallBoundary = STADIUM_OUTER_RADIUS - 0.6;
            if (curSwDist < wallBoundary + 5) {
                const swx = nextX - STADIUM_CENTER.x; const swz = nextZ - STADIUM_CENTER.z;
                const swDist = Math.sqrt(swx * swx + swz * swz);
                if (swDist > wallBoundary && !isInStadiumEntranceGap(Math.atan2(swz, swx))) {
                    const clampRatio = wallBoundary / swDist;
                    nextX = STADIUM_CENTER.x + swx * clampRatio; nextZ = STADIUM_CENTER.z + swz * clampRatio;
                }
            }

            // World edge collision - separate bounds for the main map vs the Magical Forest zone
            if (isInForestZone(nextX, nextZ) || isInForestZone(playerMesh.position.x, playerMesh.position.z)) {
                const fdx = nextX - FOREST_CENTER.x, fdz = nextZ - FOREST_CENTER.z;
                const fDist = Math.sqrt(fdx * fdx + fdz * fdz);
                const forestEdge = FOREST_RADIUS - 5;
                if (fDist > forestEdge) {
                    const ratio = forestEdge / fDist;
                    nextX = FOREST_CENTER.x + fdx * ratio; nextZ = FOREST_CENTER.z + fdz * ratio;
                }
            } else {
                const WORLD_EDGE_LIMIT = worldSize / 2 - 5;
                nextX = Math.max(-WORLD_EDGE_LIMIT, Math.min(WORLD_EDGE_LIMIT, nextX));
                nextZ = Math.max(-WORLD_EDGE_LIMIT, Math.min(WORLD_EDGE_LIMIT, nextZ));
            }

            playerMesh.position.x = nextX; playerMesh.position.z = nextZ;
            if (!playerMesh.metadata.gestureState) playerMesh.rotation.y = Math.atan2(normX, normZ);
        }
    }

    let standingGroundY = getTerrainHeight(playerMesh.position.x, playerMesh.position.z);
    for (const obj of destructibles) {
        if (!obj.hoppable) continue;
        const objX = obj.node.position.x + (obj.offsetX || 0); const objZ = obj.node.position.z + (obj.offsetZ || 0);
        if (Math.sqrt(Math.pow(playerMesh.position.x - objX, 2) + Math.pow(playerMesh.position.z - objZ, 2)) < obj.radius && obj.topY > standingGroundY) standingGroundY = obj.topY;
    }

    // Stadium floor: elevated checkerboard ring in the middle, lower plaza around it, tiered seating beyond that
    const stadiumDX = playerMesh.position.x - STADIUM_CENTER.x; const stadiumDZ = playerMesh.position.z - STADIUM_CENTER.z;
    const stadiumDist = Math.sqrt(stadiumDX * stadiumDX + stadiumDZ * stadiumDZ);
    const stadiumInnerRadius = STADIUM_ARENA_RADIUS + 1.5; // where the seating tiers begin
    if (stadiumDist <= stadiumInnerRadius) {
        const stadiumBaseY = getTerrainHeight(STADIUM_CENTER.x, STADIUM_CENTER.z);
        const onFightingTiles = Math.abs(stadiumDX) <= STADIUM_TILE_HALF && Math.abs(stadiumDZ) <= STADIUM_TILE_HALF;
        standingGroundY = onFightingTiles ? stadiumBaseY + STADIUM_TILE_TOP_OFFSET : stadiumBaseY + STADIUM_PLAZA_OFFSET;

        // Stepping off the tiles starts an actual fall (gravity-driven) - elimination only fires once the feet land
        if (wasOnFightingTiles && !onFightingTiles) {
            fallingFromRingOut = true;
            if (!isJumping) { isJumping = true; velocityY = 0; }
        }
        wasOnFightingTiles = onFightingTiles;
    } else if (stadiumDist <= STADIUM_OUTER_RADIUS) {
        // Spectator seating: walking outward climbs the tiers like stairs, walking inward descends them.
        // The height ramps smoothly near each tier boundary instead of snapping in a hard step, so the
        // character never has to stand exactly where a riser edge visually overlaps their body.
        const stadiumBaseY = getTerrainHeight(STADIUM_CENTER.x, STADIUM_CENTER.z);
        const rawTierPos = Math.max(0, Math.min(STADIUM_TIER_COUNT - 0.001, (stadiumDist - stadiumInnerRadius) / STADIUM_TIER_DEPTH));
        const tierLow = Math.floor(rawTierPos);
        const tierHigh = Math.min(STADIUM_TIER_COUNT - 1, tierLow + 1);
        const localT = rawTierPos - tierLow;
        const transitionWidth = 0.2; // last 20% of each tier's band ramps up toward the next tier
        let blendedTier = tierLow;
        if (localT > 1 - transitionWidth) {
            const blendT = (localT - (1 - transitionWidth)) / transitionWidth;
            const smooth = blendT * blendT * (3 - 2 * blendT); // smoothstep
            blendedTier = tierLow + smooth * (tierHigh - tierLow);
        }
        standingGroundY = stadiumBaseY + 0.4 + blendedTier * STADIUM_TIER_RISE + STADIUM_TIER_RISE / 2;
        wasOnFightingTiles = false;
    } else {
        wasOnFightingTiles = false;
    }

    if (isJumping) {
        velocityY += PLAYER_GRAVITY * delta; playerMesh.position.y += velocityY * delta;
        if (playerMesh.position.y <= standingGroundY) {
            playerMesh.position.y = standingGroundY; velocityY = 0; isJumping = false;
            if (fallingFromRingOut) {
                fallingFromRingOut = false;
                // Re-check at landing time (not when they stepped off) - if they scrambled back onto the
                // tiles mid-fall, this correctly does NOT eliminate them
                const ddx = playerMesh.position.x - STADIUM_CENTER.x, ddz = playerMesh.position.z - STADIUM_CENTER.z;
                const landedOnTiles = Math.abs(ddx) <= STADIUM_TILE_HALF && Math.abs(ddz) <= STADIUM_TILE_HALF;
                if (!landedOnTiles && !stadiumEliminationCooldown) {
                    stadiumEliminationCooldown = true;
                    alert("You slipped off the ring! ELIMINATED from the tournament.");
                    playerHP = MAX_HP; updateFloatingHPBar(playerMesh, playerHP);
                    playerMesh.position.set(0, getTerrainHeight(0, 0), 0);
                    setTimeout(() => { stadiumEliminationCooldown = false; }, 1500);
                }
            }
        }
    } else { playerMesh.position.y = standingGroundY; }

    animateCharacter(playerMesh, (moveVector.x !== 0 || moveVector.y !== 0), playerMesh.metadata.gestureState, delta);
    const remoteLerpT = 1 - Math.exp(-15 * delta); // fast but smooth - closes the gap well within one 50ms network tick
    for (const [id, rPlayer] of remotePlayers.entries()) {
        if (rPlayer.mesh && rPlayer.mesh.isEnabled()) {
            if (rPlayer.targetPos) {
                const p = rPlayer.mesh.position;
                p.x += (rPlayer.targetPos.x - p.x) * remoteLerpT;
                p.y += (rPlayer.targetPos.y - p.y) * remoteLerpT;
                p.z += (rPlayer.targetPos.z - p.z) * remoteLerpT;
            }
            if (rPlayer.targetRotY !== undefined) {
                // Shortest-path angle interpolation so it doesn't spin the long way around at the 180°/-180° wrap
                let diff = rPlayer.targetRotY - rPlayer.mesh.rotation.y;
                diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
                rPlayer.mesh.rotation.y += diff * remoteLerpT;
            }
            animateCharacter(rPlayer.mesh, rPlayer.mesh.metadata.isMoving, rPlayer.mesh.metadata.gestureState, delta);
        }
    }

    for (let i = visualEffects.length - 1; i >= 0; i--) { if (visualEffects[i].update()) { visualEffects[i].mesh.dispose(); visualEffects.splice(i, 1); } }

    const targetCamX = playerMesh.position.x + Math.sin(cameraAngleH) * Math.cos(cameraAngleV) * camDistance;
    const targetCamZ = playerMesh.position.z - Math.cos(cameraAngleH) * Math.cos(cameraAngleV) * camDistance;
    const targetCamY = playerMesh.position.y + CHEST_HEIGHT + Math.sin(cameraAngleV) * camDistance;

    const camLerpT = 1 - Math.exp(-8 * delta); // exponential smoothing: same "feel" at any framerate/frame-timing, no jitter
    camera.position = BABYLON.Vector3.Lerp(camera.position, new BABYLON.Vector3(targetCamX, targetCamY, targetCamZ), camLerpT);
    camera.setTarget(new BABYLON.Vector3(playerMesh.position.x, playerMesh.position.y + CHEST_HEIGHT, playerMesh.position.z));
});

// --- LOADING SCREEN: gate gameplay until the environment is built and all textures/meshes are ready ---
let gameReady = false;
const loadingScreenEl = document.getElementById('loading-screen');
const loadingStatusEl = document.getElementById('loading-status');
const loadingPercentEl = document.getElementById('loading-percent');
const loadingFillEl = document.getElementById('loading-progress-fill');

let peakWaitingItems = 0;
let lastDisplayedPct = 0;
function computeLoadingPercent() {
    const remaining = scene.getWaitingItemsCount ? scene.getWaitingItemsCount() : 0;
    if (remaining > peakWaitingItems) peakWaitingItems = remaining;
    let pct = environmentReady ? 55 : 15; // world generation is the first big chunk of work
    pct += peakWaitingItems > 0 ? 35 * (1 - remaining / peakWaitingItems) : 35; // texture/mesh readiness
    if (environmentReady && remaining === 0) pct = 100;
    pct = Math.max(pct, lastDisplayedPct); // never tick backward, even if new assets start loading later
    lastDisplayedPct = pct;
    return Math.round(Math.min(100, pct));
}

const loadingPoll = setInterval(() => {
    const pct = computeLoadingPercent();
    if (loadingPercentEl) loadingPercentEl.innerText = pct + '%';
    if (loadingFillEl) loadingFillEl.style.width = pct + '%';
    if (loadingStatusEl) {
        const remaining = scene.getWaitingItemsCount ? scene.getWaitingItemsCount() : 0;
        loadingStatusEl.innerText = !environmentReady ? 'Building the world...' : (remaining > 0 ? `Loading assets... (${remaining} left)` : 'Finalizing...');
    }
}, 200);

function checkGameReady() {
    if (environmentReady && scene.isReady()) {
        clearInterval(loadingPoll);
        gameReady = true;
        gameReadyTimestamp = performance.now();
        if (loadingPercentEl) loadingPercentEl.innerText = '100%';
        if (loadingFillEl) loadingFillEl.style.width = '100%';
        if (loadingScreenEl) { loadingScreenEl.style.opacity = '0'; setTimeout(() => { loadingScreenEl.style.display = 'none'; }, 400); }
    } else {
        requestAnimationFrame(checkGameReady);
    }
}
requestAnimationFrame(checkGameReady);

// FPS-capped render loop (Low=30 / Med=60 / High=120, selectable in the settings panel)
// We track our own delta time here (rather than relying on engine.getDeltaTime(), which is
// normally only kept accurate by engine.runRenderLoop) so gameplay speed stays truly framerate-independent.
let lastFrameTime = 0;
let lastRenderTimestamp = 0;
let frameDeltaSeconds = 1 / 60;
function throttledRenderLoop(timestamp) {
    const interval = 1000 / targetFPS;
    if (timestamp - lastFrameTime >= interval) {
        lastFrameTime = timestamp;
        const rawDeltaMs = lastRenderTimestamp ? (timestamp - lastRenderTimestamp) : 16.67;
        lastRenderTimestamp = timestamp;
        frameDeltaSeconds = Math.min(rawDeltaMs / 1000, 0.1); // clamp to avoid huge jumps after tab-switch/hitches
        scene.render();
    }
    requestAnimationFrame(throttledRenderLoop);
}
requestAnimationFrame(throttledRenderLoop);
window.addEventListener('resize', () => engine.resize());