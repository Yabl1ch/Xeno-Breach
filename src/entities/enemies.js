/**
 * Articulated Combat Robots & Bio-Mechs:
 *  - Melee Tanks (Scout, Leaper, Shieldbearer-Tank, Brute-Colossus) charge & fight in melee!
 *  - Ranged Specialists (Spitter, Sniper Drone "ОСА" with Laser Telegraph, Grenadier "МОРТИРА" with Mortar Arcs)
 *  - Visible metallic servo joints, attack windup animations, stun/knockback physics, Time-Slow & Time-Stop!
 */
(function (global) {
    'use strict';

    const XB = (global.XB = global.XB || {});

    class EnemySystem {
        constructor(scene, mapBuilder, soundEngine) {
            this.scene = scene;
            this.map = mapBuilder;
            this.sound = soundEngine;

            this.aliens = [];
            this.enemyBullets = [];
            this.flowUpdateTimer = 0;

            this._geoCache = new Map();
            this._matCache = new Map();
            this._freeBulletRecs = [];
            this._vToP = new THREE.Vector3();
            this._vMove = new THREE.Vector3();
            this._vTmp = new THREE.Vector3();
            this._vOrigin = new THREE.Vector3();
            this._vTarget = new THREE.Vector3();
            this._vBulletDir = new THREE.Vector3();
            this._vTurret = new THREE.Vector3();
            this._vFlow = new THREE.Vector3();
            this._yAxis = new THREE.Vector3(0, 1, 0);
            this._zeroVel = { x: 0, y: 0, z: 0 };

            this._iceGeo = this._getGeo('iceShell', () => new THREE.OctahedronGeometry(1.15, 0));
            this._jointGeo = this._getGeo('servoJoint', () => new THREE.SphereGeometry(0.115, 8, 8));
            this._alienGridDim = 12;
            this._alienGridCell = 16.0;
            this._alienGridHalf = 96.0;
            this._alienGrid = Array.from({ length: 144 }, () => []);
            this._alienGridBuilt = false;
        }

        _rebuildAlienGrid() {
            const dim = this._alienGridDim, cell = this._alienGridCell, half = this._alienGridHalf;
            for (let k = 0; k < this._alienGrid.length; k++) this._alienGrid[k].length = 0;
            for (let i = 0; i < this.aliens.length; i++) {
                const a = this.aliens[i];
                if (a.dying || a.hp <= 0) continue;
                const p = a.group.position;
                const gx = Math.max(0, Math.min(dim - 1, Math.floor((p.x + half) / cell)));
                const gz = Math.max(0, Math.min(dim - 1, Math.floor((p.z + half) / cell)));
                this._alienGrid[gz * dim + gx].push(a);
            }
            this._alienGridBuilt = true;
        }

        forEachAlienInRadius(x, z, radius, fn) {
            if (!this._alienGridBuilt) {
                for (let i = 0; i < this.aliens.length; i++) {
                    const a = this.aliens[i];
                    if (!a.dying && a.hp > 0) fn(a);
                }
                return;
            }
            const dim = this._alienGridDim, cell = this._alienGridCell, half = this._alienGridHalf;
            const x0 = Math.max(0, Math.min(dim - 1, Math.floor((x - radius + half) / cell)));
            const x1 = Math.max(0, Math.min(dim - 1, Math.floor((x + radius + half) / cell)));
            const z0 = Math.max(0, Math.min(dim - 1, Math.floor((z - radius + half) / cell)));
            const z1 = Math.max(0, Math.min(dim - 1, Math.floor((z + radius + half) / cell)));
            for (let gz = z0; gz <= z1; gz++) {
                const row = gz * dim;
                for (let gx = x0; gx <= x1; gx++) {
                    const bucket = this._alienGrid[row + gx];
                    for (let i = 0; i < bucket.length; i++) {
                        fn(bucket[i]);
                    }
                }
            }
        }

        _getGeo(key, factory) {
            let g = this._geoCache.get(key);
            if (!g) {
                g = factory();
                this._geoCache.set(key, g);
            }
            return g;
        }

        _getMat(key, factory) {
            let m = this._matCache.get(key);
            if (!m) {
                m = factory();
                this._matCache.set(key, m);
            }
            return m;
        }

        clearAll() {
            for (const a of this.aliens) {
                if (a.laserLine) this.scene.remove(a.laserLine);
                this.scene.remove(a.group);
            }
            this.aliens = [];
            for (const b of this.enemyBullets) {
                this.releaseEnemyBullet(b);
            }
            this.enemyBullets = [];
        }

        releaseEnemyBullet(b) {
            if (!b) return;
            if (b.isGrenade) {
                if (b.mesh) b.mesh.visible = false;
                if (b.ringMesh) b.ringMesh.visible = false;
                if (!this._freeGrenades) this._freeGrenades = [];
                if (this._freeGrenades.length < 24) {
                    this._freeGrenades.push(b);
                } else {
                    if (b.ringMesh) this.scene.remove(b.ringMesh);
                    if (b.mesh) this.scene.remove(b.mesh);
                }
                return;
            }
            if (b.mesh) b.mesh.visible = false;
            if (!this._bulletPools) this._bulletPools = new Map();
            const key = b._poolKey || 'default';
            let pool = this._bulletPools.get(key);
            if (!pool) {
                pool = [];
                this._bulletPools.set(key, pool);
            }
            if (pool.length < 96 && b._pooledMesh) {
                pool.push(b.mesh);
            } else if (b.mesh) {
                this.scene.remove(b.mesh);
            }
            b.mesh = null;
            if (b._pooledRec && this._freeBulletRecs.length < 128) {
                this._freeBulletRecs.push(b);
            }
        }

        getAliveCount() {
            let count = 0;
            for (const a of this.aliens) {
                if (!a.dying) count++;
            }
            return count;
        }

        spawnAlien(type, waveNum, door) {
            const base = XB.ENEMY_TYPES[type] || XB.ENEMY_TYPES.scout;
            const w7 = Math.max(0, waveNum - 6);
            const hpScale = 1 + w7 * 0.14 + Math.pow(w7, 1.35) * 0.035;
            const hp = Math.round((base.hpBase + waveNum * base.hpPerWave) * hpScale);
            const speed = base.speed + Math.min(waveNum * 0.25, base.speedMaxBonus) + Math.min(2.4, w7 * 0.18);
            const earlyDmg = Math.min(waveNum - 1, 5) * 0.075;
            const lateDmg = w7 > 0 ? (w7 * 0.115 + Math.pow(w7, 1.2) * 0.028) : 0;
            const dmgScale = Math.min(4.8, 1 + Math.max(0, earlyDmg) + lateDmg);
            const scaledDamage = Math.round(base.damage * dmgScale);
            const cdMult = Math.max(0.60, 1 - w7 * 0.025);

            const group = new THREE.Group();
            const hipPivot = new THREE.Group();
            group.add(hipPivot);

            const isCloakerSkin = Boolean(base.isCloaker);
            const skinMat = isCloakerSkin
                ? new THREE.MeshStandardMaterial({
                    color: base.bodyColor,
                    roughness: 0.34,
                    metalness: 0.58,
                    emissive: base.bodyColor,
                    emissiveIntensity: 0.16,
                    transparent: true,
                    opacity: 1.0
                })
                : this._getMat(`skin_${base.bodyColor}_${base.bodyColor}_0.15`, () => new THREE.MeshStandardMaterial({
                    color: base.bodyColor,
                    roughness: 0.34,
                    metalness: 0.58,
                    emissive: base.bodyColor,
                    emissiveIntensity: 0.15
                }));
            const armorMat = this._getMat('armor_' + base.armorColor, () => new THREE.MeshStandardMaterial({
                color: base.armorColor,
                roughness: 0.30,
                metalness: 0.86
            }));
            const armorTrimMat = this._getMat('armorTrim', () => new THREE.MeshStandardMaterial({
                color: 0x0f172a,
                roughness: 0.28,
                metalness: 0.90
            }));
            const servoMat = this._getMat('servo', () => new THREE.MeshStandardMaterial({
                color: 0x64748b,
                roughness: 0.24,
                metalness: 0.92
            }));
            const eyeMat = this._getMat('eye_' + base.eyeColor, () => new THREE.MeshBasicMaterial({ color: base.eyeColor }));

            // Layered Pelvis & Hip Piston Plates
            hipPivot.position.y = 1.1;
            const pelvis = new THREE.Mesh(this._getGeo('pelvis', () => new THREE.BoxGeometry(0.62, 0.24, 0.42)), armorMat);
            pelvis.userData.hitPart = 'body';
            const waistPistonGeo = this._getGeo('waistPiston', () => new THREE.CylinderGeometry(0.05, 0.05, 0.34, 6));
            const waistPistonL = new THREE.Mesh(waistPistonGeo, servoMat);
            waistPistonL.position.set(-0.22, 0.16, 0.14);
            const waistPistonR = new THREE.Mesh(waistPistonGeo, servoMat);
            waistPistonR.position.set(0.22, 0.16, 0.14);
            hipPivot.add(pelvis, waistPistonL, waistPistonR);

            // Multi-Segment Articulated Cyber-Tail for Agile Stalkers
            let tailPivot = null;
            if (type === 'scout' || type === 'leaper' || type === 'turret_killer') {
                tailPivot = new THREE.Group();
                tailPivot.position.set(0, 0.06, -0.22);
                const t1 = new THREE.Mesh(this._getGeo('tail1', () => new THREE.CylinderGeometry(0.06, 0.08, 0.44, 6)), armorMat);
                t1.rotation.x = -Math.PI / 2.6;
                t1.position.set(0, 0.06, -0.22);
                const t2 = new THREE.Mesh(this._getGeo('tail2', () => new THREE.ConeGeometry(0.055, 0.45, 5)), eyeMat);
                t2.rotation.x = -Math.PI / 2.1;
                t2.position.set(0, 0.14, -0.56);
                t1.userData.hitPart = 'body';
                t2.userData.hitPart = 'body';
                tailPivot.add(t1, t2);
                hipPivot.add(tailPivot);
            }

            const torsoPivot = new THREE.Group();
            torsoPivot.position.y = 0.12;
            torsoPivot.rotation.x = base.torsoLean;
            hipPivot.add(torsoPivot);

            const abdomen = new THREE.Mesh(this._getGeo('abdomen', () => new THREE.CylinderGeometry(0.25, 0.2, 0.38, 10)), servoMat);
            abdomen.position.y = 0.18;
            abdomen.userData.hitPart = 'body';
            torsoPivot.add(abdomen);

            // Layered Industrial Carapace Chassis + Reactive Armor Plates
            const isHeavyFrame = (type === 'brute' || type === 'overlord' || type === 'heavy_gunner' || type === 'dreadnought' || type === 'siege_ram' || type === 'plasma_mortar' || type === 'titan_shield' || type === 'apex_juggernaut');
            const isShieldFrame = Boolean(base.hasFrontShield);
            const chestKey = isHeavyFrame ? 'heavy' : (isShieldFrame ? 'shield' : 'std');
            const chestW = isHeavyFrame ? 1.18 : (isShieldFrame ? 0.92 : 0.72);
            const chest = new THREE.Mesh(this._getGeo('chest_' + chestKey, () => new THREE.BoxGeometry(chestW, 0.62, 0.48)), armorMat);
            chest.position.y = 0.58;
            chest.castShadow = Boolean(base.isBoss);
            chest.userData.hitPart = 'body';
            torsoPivot.add(chest);

            const chestFront = new THREE.Mesh(this._getGeo('chestFront_' + chestKey, () => new THREE.BoxGeometry(chestW * 0.84, 0.44, 0.14)), skinMat);
            chestFront.position.set(0, 0.6, 0.24);
            chestFront.rotation.x = -0.14;
            chestFront.userData.hitPart = 'body';
            torsoPivot.add(chestFront);

            if (base.isSiegeRam) {
                const ramProW = new THREE.Mesh(this._getGeo('ramProw', () => new THREE.BoxGeometry(chestW * 1.18, 0.56, 0.44)), eyeMat);
                ramProW.position.set(0, 0.56, 0.42);
                ramProW.userData.hitPart = 'body';
                torsoPivot.add(ramProW);
            }

            const chestPlateGeo = this._getGeo('chestPlate_' + chestKey, () => new THREE.BoxGeometry(chestW * 0.28, 0.38, 0.08));
            const chestPlateL = new THREE.Mesh(chestPlateGeo, armorTrimMat);
            chestPlateL.position.set(-chestW * 0.26, 0.59, 0.31);
            chestPlateL.rotation.set(-0.14, 0.18, 0);
            const chestPlateR = new THREE.Mesh(chestPlateGeo, armorTrimMat);
            chestPlateR.position.set(chestW * 0.26, 0.59, 0.31);
            chestPlateR.rotation.set(-0.14, -0.18, 0);
            torsoPivot.add(chestPlateL, chestPlateR);

            // Collar Armor Guards & Exhaust Vents
            const collarGeo = this._getGeo('collar', () => new THREE.BoxGeometry(0.2, 0.16, 0.36));
            const ventGeo = this._getGeo('vent', () => new THREE.BoxGeometry(0.1, 0.22, 0.08));
            [-chestW * 0.34, chestW * 0.34].forEach(vx => {
                const collar = new THREE.Mesh(collarGeo, armorMat);
                collar.position.set(vx, 0.9, 0.04);
                collar.rotation.z = vx < 0 ? 0.25 : -0.25;
                const vent = new THREE.Mesh(ventGeo, eyeMat);
                vent.position.set(vx, 0.7, 0.29);
                torsoPivot.add(collar, vent);
            });

            // Dorsal Reactor / Spine Vertebrae / Mortar / Fuel Tanks / Ammo Hopper
            const spinePack = new THREE.Mesh(this._getGeo('spine_' + chestKey, () => new THREE.BoxGeometry(chestW * 0.56, 0.56, 0.3)), skinMat);
            spinePack.position.set(0, 0.58, -0.32);
            spinePack.userData.hitPart = 'body';
            torsoPivot.add(spinePack);

            let backTurbine = null;
            if (isHeavyFrame) {
                const stackGeo = this._getGeo('exStack', () => new THREE.CylinderGeometry(0.085, 0.11, 0.68, 8));
                const capGeo = this._getGeo('exCap', () => new THREE.CylinderGeometry(0.1, 0.09, 0.12, 8));
                [-0.36, 0.36].forEach(ex => {
                    const stack = new THREE.Mesh(stackGeo, servoMat);
                    stack.position.set(ex, 1.06, -0.36);
                    stack.rotation.x = -0.25;
                    const cap = new THREE.Mesh(capGeo, eyeMat);
                    cap.position.set(ex, 1.38, -0.44);
                    cap.rotation.x = -0.25;
                    torsoPivot.add(stack, cap);
                });
                const turbCowling = new THREE.Mesh(this._getGeo('turbCowling', () => new THREE.TorusGeometry(0.24, 0.045, 6, 16)), armorMat);
                turbCowling.position.set(0, 0.62, -0.5);
                backTurbine = new THREE.Mesh(this._getGeo('backTurbine', () => new THREE.OctahedronGeometry(0.18, 0)), eyeMat);
                backTurbine.position.set(0, 0.62, -0.5);
                torsoPivot.add(turbCowling, backTurbine);
            }

            let ammoDrum = null;
            if (type === 'grenadier' || type === 'dreadnought' || type === 'plasma_mortar') {
                const tubeOffsets = type === 'plasma_mortar' ? [-0.24, 0.24] : [0];
                tubeOffsets.forEach(ox => {
                    const mortar = new THREE.Mesh(this._getGeo('mortar', () => new THREE.CylinderGeometry(0.18, 0.21, 0.82, 12)), armorMat);
                    mortar.position.set(ox, 0.98, -0.26);
                    mortar.rotation.x = -0.38;
                    const mRim = new THREE.Mesh(this._getGeo('mRim', () => new THREE.TorusGeometry(0.18, 0.035, 6, 16)), eyeMat);
                    mRim.position.set(ox, 1.35, -0.4);
                    mRim.rotation.x = Math.PI / 2 - 0.38;
                    torsoPivot.add(mortar, mRim);
                });
                ammoDrum = new THREE.Mesh(this._getGeo('ammoDrum', () => new THREE.CylinderGeometry(0.18, 0.18, 0.28, 10)), skinMat);
                ammoDrum.rotation.z = Math.PI / 2;
                ammoDrum.position.set(-0.34, 0.56, -0.22);
                const mast = new THREE.Mesh(this._getGeo('mast', () => new THREE.BoxGeometry(0.08, 0.42, 0.08)), servoMat);
                mast.position.set(0.32, 0.98, 0.04);
                const sensor = new THREE.Mesh(this._getGeo('sensor', () => new THREE.BoxGeometry(0.12, 0.1, 0.18)), eyeMat);
                sensor.position.set(0.32, 1.2, 0.08);
                torsoPivot.add(ammoDrum, mast, sensor);
            }

            if (base.isGunner) {
                const hopper = new THREE.Mesh(this._getGeo('mgHopper', () => new THREE.BoxGeometry(0.46, 0.50, 0.34)), armorTrimMat);
                hopper.position.set(0, 0.58, -0.42);
                const belt = new THREE.Mesh(this._getGeo('mgBelt', () => new THREE.BoxGeometry(0.56, 0.12, 0.12)), eyeMat);
                belt.position.set(0.24, 0.52, -0.22);
                torsoPivot.add(hopper, belt);
            }

            if (base.isCryoUnit || base.isPyroUnit || base.isAcidUnit) {
                const tankGeo = this._getGeo('elemTank', () => new THREE.CylinderGeometry(0.11, 0.11, 0.62, 8));
                const capGeo = this._getGeo('elemCap', () => new THREE.SphereGeometry(0.11, 8, 6));
                [-0.20, 0.20].forEach(tx => {
                    const tank = new THREE.Mesh(tankGeo, eyeMat);
                    tank.position.set(tx, 0.64, -0.44);
                    const cap = new THREE.Mesh(capGeo, servoMat);
                    cap.position.set(tx, 0.95, -0.44);
                    torsoPivot.add(tank, cap);
                });
            }

            if (type === 'turret_killer' || base.isEmpDisruptor) {
                const pylonGeo = this._getGeo('empPylon', () => new THREE.CylinderGeometry(0.06, 0.09, 0.65, 8));
                [-0.36, 0.36].forEach(px => {
                    const pylon = new THREE.Mesh(pylonGeo, eyeMat);
                    pylon.position.set(px, 1.05, -0.18);
                    pylon.rotation.z = px < 0 ? 0.25 : -0.25;
                    torsoPivot.add(pylon);
                });
            }

            let gravRing = null;
            if (base.isGravityUnit) {
                gravRing = new THREE.Mesh(this._getGeo('gravRing', () => new THREE.TorusGeometry(0.68, 0.045, 6, 20)), eyeMat);
                gravRing.rotation.x = Math.PI / 2.2;
                gravRing.position.set(0, 0.62, 0);
                torsoPivot.add(gravRing);
            }

            let medicHalo = null;
            if (base.isMedic) {
                const crossA = new THREE.Mesh(this._getGeo('medCrossA', () => new THREE.BoxGeometry(0.42, 0.12, 0.14)), eyeMat);
                const crossB = new THREE.Mesh(this._getGeo('medCrossB', () => new THREE.BoxGeometry(0.12, 0.42, 0.14)), eyeMat);
                crossA.position.set(0, 1.08, -0.24);
                crossB.position.set(0, 1.08, -0.24);
                medicHalo = new THREE.Mesh(this._getGeo('medHalo', () => new THREE.TorusGeometry(0.44, 0.035, 6, 18)), eyeMat);
                medicHalo.rotation.x = Math.PI / 2;
                medicHalo.position.set(0, 0.12, 0);
                torsoPivot.add(crossA, crossB);
                group.add(medicHalo);
            }

            if (base.isRocketUnit) {
                const podBox = new THREE.Mesh(this._getGeo('rocketPod', () => new THREE.BoxGeometry(0.42, 0.36, 0.56)), armorTrimMat);
                podBox.position.set(-0.56, 1.02, -0.04);
                const tipEye = new THREE.Mesh(this._getGeo('rocketPodTip', () => new THREE.BoxGeometry(0.36, 0.28, 0.08)), eyeMat);
                tipEye.position.set(-0.56, 1.02, 0.25);
                torsoPivot.add(podBox, tipEye);
            }

            let shieldAuraRing = null;
            if (base.isShieldProjector) {
                shieldAuraRing = new THREE.Mesh(
                    this._getGeo('projAuraRing', () => new THREE.TorusGeometry(2.6, 0.055, 6, 28)),
                    this._getMat('projAuraMat', () => new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.48 }))
                );
                shieldAuraRing.rotation.x = Math.PI / 2;
                shieldAuraRing.position.y = 0.22;
                group.add(shieldAuraRing);
            }

            let bombCore = null;
            if (base.isSapper) {
                bombCore = new THREE.Mesh(this._getGeo('sapperBomb', () => new THREE.SphereGeometry(0.32, 10, 10)), eyeMat);
                bombCore.position.set(0, 0.64, 0.28);
                const backBomb = new THREE.Mesh(this._getGeo('sapperBombBack', () => new THREE.CylinderGeometry(0.22, 0.22, 0.52, 10)), eyeMat);
                backBomb.position.set(0, 0.66, -0.44);
                torsoPivot.add(bombCore, backBomb);
            }

            const thrusterGlows = [];
            if (type === 'leaper' || type === 'sniper' || type === 'overlord' || type === 'rail_enforcer' || type === 'dreadnought') {
                const podGeo = this._getGeo('pod', () => new THREE.CylinderGeometry(0.09, 0.12, 0.48, 8));
                const flameGeo = this._getGeo('flame', () => new THREE.ConeGeometry(0.1, 0.34, 6));
                [-0.26, 0.26].forEach(tx => {
                    const pod = new THREE.Mesh(podGeo, armorMat);
                    pod.position.set(tx, 0.66, -0.42);
                    pod.rotation.x = -0.35;
                    const flame = new THREE.Mesh(flameGeo, eyeMat);
                    flame.position.set(tx, 0.38, -0.5);
                    flame.rotation.x = Math.PI - 0.35;
                    torsoPivot.add(pod, flame);
                    thrusterGlows.push(flame);
                });
            }

            // Glowing Reactor Core + Armored Cage on Chest
            const coreGlow = new THREE.Mesh(this._getGeo('coreGlow', () => new THREE.OctahedronGeometry(0.2, 0)), eyeMat);
            coreGlow.position.set(0, 0.58, 0.3);
            coreGlow.userData.hitPart = 'body';
            const coreFrame = new THREE.Mesh(this._getGeo('coreFrame', () => new THREE.TorusGeometry(0.22, 0.03, 6, 16)), servoMat);
            coreFrame.position.copy(coreGlow.position);
            torsoPivot.add(coreGlow, coreFrame);

            // Shoulder Servo Joints + Layered Angular Armor Pauldrons + Hydraulic Dampers
            const shX = isHeavyFrame ? 0.72 : (isShieldFrame ? 0.56 : 0.47);
            const shoulderGeo = this._getGeo('shoulder_' + (isHeavyFrame ? 'heavy' : 'std'), () => new THREE.BoxGeometry(
                isHeavyFrame ? 0.46 : 0.3,
                isHeavyFrame ? 0.36 : 0.24,
                isHeavyFrame ? 0.48 : 0.34
            ));
            const shL = new THREE.Mesh(shoulderGeo, armorMat);
            const shR = new THREE.Mesh(shoulderGeo, armorMat);
            shL.position.set(-shX, 0.82, 0); shL.rotation.z = 0.22;
            shR.position.set( shX, 0.82, 0); shR.rotation.z = -0.22;
            const shTrimGeo = this._getGeo('shTrim', () => new THREE.BoxGeometry(0.12, 0.08, 0.36));
            const shTrimL = new THREE.Mesh(shTrimGeo, eyeMat);
            const shTrimR = new THREE.Mesh(shTrimGeo, eyeMat);
            shTrimL.position.set(-shX - 0.05, 0.94, 0);
            shTrimR.position.set( shX + 0.05, 0.94, 0);
            const shPistonGeo = this._getGeo('shPiston', () => new THREE.CylinderGeometry(0.038, 0.038, 0.32, 6));
            const shPistonL = new THREE.Mesh(shPistonGeo, servoMat);
            shPistonL.position.set(-shX + 0.14, 0.66, -0.14);
            shPistonL.rotation.z = -0.35;
            const shPistonR = new THREE.Mesh(shPistonGeo, servoMat);
            shPistonR.position.set(shX - 0.14, 0.66, -0.14);
            shPistonR.rotation.z = 0.35;
            torsoPivot.add(shL, shR, shTrimL, shTrimR, shPistonL, shPistonR);

            // Boss shoulder rail-cannons (Overlord, Dreadnought & Apex Juggernaut!)
            if (base.isBoss) {
                const cannonGeo = this._getGeo('bossCannon', () => new THREE.CylinderGeometry(0.12, 0.14, 0.85, 8));
                const tipGeo = this._getGeo('bossCannonTip', () => new THREE.SphereGeometry(0.11, 8, 8));
                [-shX, shX].forEach(sx => {
                    const cannon = new THREE.Mesh(cannonGeo, armorMat);
                    cannon.rotation.x = Math.PI / 2;
                    cannon.position.set(sx, 1.12, 0.28);
                    const tip = new THREE.Mesh(tipGeo, eyeMat);
                    tip.position.set(sx, 1.12, 0.72);
                    torsoPivot.add(cannon, tip);
                });
            }

            // Head + Hydraulic Servo Neck + Armored Exo-Helmet & Optics (Headshot x1.75!)
            const neck = new THREE.Mesh(this._getGeo('neck', () => new THREE.CylinderGeometry(0.12, 0.15, 0.2, 8)), servoMat);
            neck.position.set(0, 0.95, 0.04);
            neck.userData.hitPart = 'head';
            torsoPivot.add(neck);

            const headGroup = new THREE.Group();
            headGroup.position.set(0, 1.22, 0.08);
            torsoPivot.add(headGroup);

            const cranium = new THREE.Mesh(this._getGeo('cranium', () => new THREE.BoxGeometry(0.46, 0.42, 0.48)), skinMat);
            cranium.userData.hitPart = 'head';
            headGroup.add(cranium);

            const helmBrow = new THREE.Mesh(this._getGeo('helmBrow', () => new THREE.BoxGeometry(0.5, 0.14, 0.52)), armorMat);
            helmBrow.position.set(0, 0.17, 0.02);
            helmBrow.userData.hitPart = 'head';
            headGroup.add(helmBrow);

            const helmVisorFrame = new THREE.Mesh(this._getGeo('helmVisorFrame', () => new THREE.BoxGeometry(0.48, 0.18, 0.16)), armorTrimMat);
            helmVisorFrame.position.set(0, 0.04, 0.19);
            helmVisorFrame.userData.hitPart = 'head';
            headGroup.add(helmVisorFrame);

            const jaw = new THREE.Mesh(this._getGeo('jaw', () => new THREE.BoxGeometry(0.32, 0.16, 0.34)), armorMat);
            jaw.position.set(0, -0.18, 0.12);
            jaw.userData.hitPart = 'head';
            headGroup.add(jaw);

            if (isHeavyFrame) {
                const hornCount = (type === 'overlord' || type === 'dreadnought') ? 2 : 1;
                for (let h = 0; h < hornCount; h++) {
                    const hornGeo = this._getGeo('horn_' + h, () => new THREE.ConeGeometry(0.09, 0.58 + h * 0.16, 6));
                    const hL = new THREE.Mesh(hornGeo, armorMat);
                    const hR = new THREE.Mesh(hornGeo, armorMat);
                    hL.position.set(-0.24 - h * 0.08, 0.32 + h * 0.08, 0.02); hL.rotation.z = 0.45 + h * 0.2;
                    hR.position.set( 0.24 + h * 0.08, 0.32 + h * 0.08, 0.02); hR.rotation.z = -0.45 - h * 0.2;
                    hL.userData.hitPart = 'head'; hR.userData.hitPart = 'head';
                    headGroup.add(hL, hR);
                }
                const triadVisor = new THREE.Mesh(this._getGeo('triadVisor', () => new THREE.BoxGeometry(0.44, 0.10, 0.12)), eyeMat);
                triadVisor.position.set(0, 0.03, 0.25);
                triadVisor.userData.hitPart = 'head';
                headGroup.add(triadVisor);
            } else if (base.isSniper) {
                const lens = new THREE.Mesh(this._getGeo('sniperLens', () => new THREE.CylinderGeometry(0.12, 0.12, 0.26, 12)), eyeMat);
                lens.rotation.x = Math.PI / 2;
                lens.position.set(0, 0.04, 0.26);
                lens.userData.hitPart = 'head';
                const scopeSide = new THREE.Mesh(this._getGeo('sniperSideLens', () => new THREE.CylinderGeometry(0.055, 0.055, 0.22, 8)), eyeMat);
                scopeSide.rotation.x = Math.PI / 2;
                scopeSide.position.set(0.16, 0.08, 0.24);
                scopeSide.userData.hitPart = 'head';
                const ant = new THREE.Mesh(this._getGeo('sniperAnt', () => new THREE.CylinderGeometry(0.02, 0.02, 0.65, 6)), servoMat);
                ant.position.set(0.2, 0.42, -0.14);
                ant.userData.hitPart = 'head';
                headGroup.add(lens, scopeSide, ant);
            } else {
                const visor = new THREE.Mesh(this._getGeo('stdVisor', () => new THREE.BoxGeometry(0.40, 0.10, 0.18)), eyeMat);
                visor.position.set(0, 0.04, 0.22);
                visor.userData.hitPart = 'head';
                headGroup.add(visor);
            }

            // Articulated Robotic Arms with Spinning Miniguns, Thermal Saws, EMP Cutters & Energy Shields
            const shEnergyMat = this._getMat('shEnergy', () => new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.58 }));
            const armUpperGeo = this._getGeo('armUpper', () => new THREE.CylinderGeometry(0.12, 0.1, 0.48, 8));
            const armForearmGeo = this._getGeo('armForearm', () => new THREE.CylinderGeometry(0.105, 0.085, 0.48, 8));
            const armPistonGeo = this._getGeo('armPiston', () => new THREE.CylinderGeometry(0.032, 0.032, 0.36, 6));
            let gunBarrelsR = null;
            let gunBarrelsL = null;
            let sawL = null;
            let sawR = null;

            const buildGatlingMount = (armPivot, side) => {
                const receiver = new THREE.Mesh(this._getGeo('mgRecv', () => new THREE.BoxGeometry(0.20, 0.22, 0.42)), armorMat);
                receiver.position.set(0, -0.66, 0.38);
                armPivot.add(receiver);

                const cluster = new THREE.Group();
                cluster.position.set(0, -0.66, 0.92);
                const barrelGeo = this._getGeo('mgBarrel', () => new THREE.CylinderGeometry(0.022, 0.022, 0.86, 6));
                for (let b = 0; b < 6; b++) {
                    const ang = (b / 6) * Math.PI * 2;
                    const bar = new THREE.Mesh(barrelGeo, servoMat);
                    bar.rotation.x = Math.PI / 2;
                    bar.position.set(Math.cos(ang) * 0.068, Math.sin(ang) * 0.068, 0);
                    cluster.add(bar);
                }
                const muzzleRing = new THREE.Mesh(this._getGeo('mgRing', () => new THREE.TorusGeometry(0.085, 0.018, 6, 12)), eyeMat);
                muzzleRing.position.z = 0.38;
                cluster.add(muzzleRing);
                armPivot.add(cluster);
                if (side === 1) gunBarrelsR = cluster;
                else gunBarrelsL = cluster;
            };

            const makeArm = (side) => {
                const armPivot = new THREE.Group();
                armPivot.position.set(side * (shX + 0.05), 0.74, 0);

                const shJoint = new THREE.Mesh(this._jointGeo, servoMat);
                armPivot.add(shJoint);

                const upper = new THREE.Mesh(armUpperGeo, skinMat);
                upper.position.y = -0.22;
                upper.userData.hitPart = 'body';
                armPivot.add(upper);

                const piston = new THREE.Mesh(armPistonGeo, servoMat);
                piston.position.set(side * 0.09, -0.24, -0.09);
                armPivot.add(piston);

                const elbow = new THREE.Mesh(this._jointGeo, servoMat);
                elbow.position.y = -0.46;
                armPivot.add(elbow);

                const forearm = new THREE.Mesh(armForearmGeo, armorMat);
                forearm.position.set(0, -0.6, 0.14);
                forearm.rotation.x = -0.58;
                forearm.userData.hitPart = 'body';
                armPivot.add(forearm);

                if ((side === 1 && base.isGunner && !base.isPyroUnit) || (side === -1 && base.isHeavyGunner)) {
                    buildGatlingMount(armPivot, side);
                } else if (side === 1 && (type === 'spitter' || base.isSniper || base.isCryoUnit || base.isPyroUnit || base.isAcidUnit || base.isEmpDisruptor || base.isGravityUnit || base.isMedic || base.isRocketUnit)) {
                    const barrelLen = base.isRailEnforcer ? 1.45 : (base.isSniper ? 1.25 : 0.88);
                    const gun = new THREE.Mesh(this._getGeo('armGun_' + barrelLen, () => new THREE.BoxGeometry(0.14, 0.16, barrelLen)), armorMat);
                    gun.position.set(0, -0.66, 0.54);
                    const coils = new THREE.Mesh(this._getGeo('armCoils_' + barrelLen, () => new THREE.CylinderGeometry(0.055, 0.055, barrelLen * 0.6, 8)), skinMat);
                    coils.rotation.x = Math.PI / 2;
                    coils.position.set(0, -0.6, 0.5);
                    const gunTip = new THREE.Mesh(this._getGeo('gunTip', () => new THREE.SphereGeometry(0.08, 8, 8)), eyeMat);
                    gunTip.position.set(0, -0.66, 0.54 + barrelLen / 2);
                    armPivot.add(gun, coils, gunTip);
                    if (base.isSniper) {
                        const scope = new THREE.Mesh(this._getGeo('armScope', () => new THREE.CylinderGeometry(0.04, 0.048, 0.42, 8)), servoMat);
                        scope.rotation.x = Math.PI / 2;
                        scope.position.set(0, -0.52, 0.52);
                        armPivot.add(scope);
                    }
                } else if (side === -1 && isShieldFrame) {
                    const shFrame = new THREE.Mesh(this._getGeo('shFrame', () => new THREE.BoxGeometry(1.12, 1.76, 0.12)), armorMat);
                    shFrame.position.set(0.18, -0.55, 0.52);
                    const shEnergy = new THREE.Mesh(this._getGeo('shEnergy', () => new THREE.BoxGeometry(0.96, 1.54, 0.14)), shEnergyMat);
                    shEnergy.position.copy(shFrame.position);
                    const shBar = new THREE.Mesh(this._getGeo('shBar', () => new THREE.BoxGeometry(1.06, 0.16, 0.16)), eyeMat);
                    shBar.position.set(0.18, -0.35, 0.54);
                    const shEmitGeo = this._getGeo('shEmit', () => new THREE.BoxGeometry(0.28, 0.16, 0.18));
                    const shEmitterTop = new THREE.Mesh(shEmitGeo, servoMat);
                    shEmitterTop.position.set(0.18, 0.34, 0.54);
                    const shEmitterBot = new THREE.Mesh(shEmitGeo, servoMat);
                    shEmitterBot.position.set(0.18, -1.42, 0.54);
                    shEnergy.userData.isEnemyShield = true;
                    shFrame.userData.isEnemyShield = true;
                    shBar.userData.isEnemyShield = true;
                    armPivot.add(shFrame, shEnergy, shBar, shEmitterTop, shEmitterBot);
                } else if (base.isBerserker) {
                    const saw = new THREE.Mesh(this._getGeo('chainSaw', () => new THREE.CylinderGeometry(0.28, 0.28, 0.045, 10)), eyeMat);
                    saw.rotation.z = Math.PI / 2;
                    saw.position.set(0, -0.78, 0.52);
                    const sawHousing = new THREE.Mesh(this._getGeo('sawMount', () => new THREE.BoxGeometry(0.14, 0.14, 0.42)), armorMat);
                    sawHousing.position.set(0, -0.78, 0.34);
                    armPivot.add(sawHousing, saw);
                    if (side === -1) sawL = saw;
                    else sawR = saw;
                } else if (type === 'turret_killer') {
                    const cutter = new THREE.Mesh(this._getGeo('empCutter', () => new THREE.BoxGeometry(0.08, 0.22, 0.62)), eyeMat);
                    cutter.position.set(0, -0.78, 0.48);
                    armPivot.add(cutter);
                } else if (type === 'brute') {
                    const fist = new THREE.Mesh(this._getGeo('heavyFist', () => new THREE.BoxGeometry(0.36, 0.38, 0.42)), armorMat);
                    fist.position.set(0, -0.82, 0.32);
                    const knuckle = new THREE.Mesh(this._getGeo('heavyKnuckle', () => new THREE.BoxGeometry(0.38, 0.14, 0.44)), eyeMat);
                    knuckle.position.set(0, -0.82, 0.36);
                    armPivot.add(fist, knuckle);
                } else {
                    const clawLen = type === 'leaper' ? 0.58 : 0.34;
                    const claw = new THREE.Mesh(this._getGeo('claw_' + (type === 'leaper' ? 'long' : 'std'), () => new THREE.ConeGeometry(0.085, clawLen, 5)), eyeMat);
                    claw.position.set(0, -0.82, 0.36);
                    claw.rotation.x = Math.PI * 0.42;
                    armPivot.add(claw);
                }
                torsoPivot.add(armPivot);
                return armPivot;
            };
            const armL = makeArm(-1);
            const armR = makeArm(1);

            // Articulated Robotic Legs with Kneecap Armor & Hydraulic Ankles
            const thighGeo = this._getGeo('thigh', () => new THREE.CylinderGeometry(0.15, 0.12, 0.54, 8));
            const thighArmorGeo = this._getGeo('thighArmor', () => new THREE.BoxGeometry(0.24, 0.36, 0.26));
            const kneePadGeo = this._getGeo('kneePad', () => new THREE.BoxGeometry(0.22, 0.2, 0.12));
            const shinGeo = this._getGeo('shin', () => new THREE.CylinderGeometry(0.11, 0.09, 0.52, 8));
            const footGeo = this._getGeo('foot', () => new THREE.BoxGeometry(0.22, 0.13, 0.42));

            const makeLeg = (side) => {
                const legPivot = new THREE.Group();
                legPivot.position.set(side * (isHeavyFrame ? 0.34 : 0.23), -0.05, 0);

                const hipJoint = new THREE.Mesh(this._jointGeo, servoMat);
                legPivot.add(hipJoint);

                const thigh = new THREE.Mesh(thighGeo, skinMat);
                thigh.position.y = -0.26;
                thigh.userData.hitPart = 'body';
                legPivot.add(thigh);

                const thighArmor = new THREE.Mesh(thighArmorGeo, armorMat);
                thighArmor.position.set(0, -0.25, 0.04);
                thighArmor.userData.hitPart = 'body';
                legPivot.add(thighArmor);

                const shinPivot = new THREE.Group();
                shinPivot.position.set(0, -0.52, 0);
                const kneeJoint = new THREE.Mesh(this._jointGeo, servoMat);
                const kneePad = new THREE.Mesh(kneePadGeo, armorMat);
                kneePad.position.set(0, 0.02, 0.12);
                shinPivot.add(kneeJoint, kneePad);

                const shin = new THREE.Mesh(shinGeo, armorMat);
                shin.position.y = -0.24;
                shin.userData.hitPart = 'body';
                shinPivot.add(shin);

                const foot = new THREE.Mesh(footGeo, armorMat);
                foot.position.set(0, -0.49, 0.1);
                foot.userData.hitPart = 'body';
                shinPivot.add(foot);

                legPivot.add(shinPivot);
                hipPivot.add(legPivot);
                return { legPivot, shinPivot };
            };
            const legL = makeLeg(-1);
            const legR = makeLeg(1);

            const iceShell = new THREE.Mesh(
                this._iceGeo,
                this._getMat('iceShellMat', () => new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.45 }))
            );
            iceShell.position.y = 1.45;
            iceShell.scale.set(0.95, 1.5, 0.95);
            iceShell.visible = false;
            group.add(iceShell);

            let bossRing = null;
            let bossOuterRing = null;
            if (base.isBoss) {
                bossRing = new THREE.Mesh(
                    this._getGeo('bossRing', () => new THREE.TorusGeometry(1.15, 0.06, 8, 24)),
                    this._getMat('bossRingMat1', () => new THREE.MeshBasicMaterial({ color: 0xfacc15 }))
                );
                bossRing.position.y = 1.5;
                bossRing.rotation.x = Math.PI / 2.2;
                bossOuterRing = new THREE.Mesh(
                    this._getGeo('bossOuterRing', () => new THREE.TorusGeometry(1.42, 0.045, 6, 24)),
                    this._getMat('bossRingMat2', () => new THREE.MeshBasicMaterial({ color: 0x4ade80 }))
                );
                bossOuterRing.position.y = 1.5;
                bossOuterRing.rotation.x = -Math.PI / 2.5;
                group.add(bossRing, bossOuterRing);
            }

            // Visible Red/Cyan Laser Sight Line for Snipers & Rail Enforcers with static zero-GC BufferAttribute!
            let laserLine = null;
            let laserArr = null;
            let laserPosAttr = null;
            if (base.isSniper) {
                const lGeo = new THREE.BufferGeometry();
                laserArr = new Float32Array(6);
                laserPosAttr = new THREE.BufferAttribute(laserArr, 3);
                lGeo.setAttribute('position', laserPosAttr);
                const laserColor = base.isRailEnforcer ? 0x38bdf8 : 0xf43f5e;
                laserLine = new THREE.Line(
                    lGeo,
                    this._getMat('sniperLaser_' + laserColor, () => new THREE.LineBasicMaterial({ color: laserColor, transparent: true, opacity: 0.85 }))
                );
                laserLine.visible = false;
                this.scene.add(laserLine);
            }

            group.scale.setScalar(base.scale);

            door.openTimer = 3.2;
            const laneOffset = (Math.random() - 0.5) * 4.8;
            const sx = door.x + laneOffset;
            const sz = door.spawnZ - Math.random() * 2.5;
            group.position.set(sx, 0, sz);

            this._spawnSeq = (this._spawnSeq || 0) + 1;
            const squadSlot = this._spawnSeq % 6;
            const alienObj = {
                type,
                cfg: base,
                group,
                hipPivot,
                torsoPivot,
                headGroup,
                tailPivot,
                armL,
                armR,
                legL,
                legR,
                coreGlow,
                thrusterGlows,
                iceShell,
                bossRing,
                bossOuterRing,
                backTurbine,
                ammoDrum,
                gunBarrelsR,
                gunBarrelsL,
                sawL,
                sawR,
                bombCore,
                gravRing,
                medicHalo,
                shieldAuraRing,
                laserLine,
                laserArr,
                laserPosAttr,
                skinMat,
                hp,
                maxHp: hp,
                speed,
                score: base.score,
                attackRange: base.attackRange,
                damage: scaledDamage,
                cdMult,
                radius: base.radius,
                ranged: base.ranged,
                strideFreq: base.strideFreq,
                strideAmp: base.strideAmp,
                baseLean: base.torsoLean,
                baseScale: base.scale,
                baseEmissive: 0.16,
                exitingDoor: door,
                flankSign: (squadSlot % 2 === 0) ? 1 : -1,
                strafeSign: (squadSlot % 2 === 0) ? 1 : -1,
                formationBias: ((squadSlot % 3) - 1) * 0.24,
                strafeTimer: 1.8 + Math.random() * 1.4,
                _flankLockTimer: 0,
                _noShotTime: 0,
                _pushOverrideTimer: 0,
                leapCooldown: 2.4 + Math.random() * 2.0,
                leapVy: 0,
                inAir: false,
                attackCooldown: 0.65 + Math.random() * 0.75,
                attackWindup: 0,
                burstLeft: 0,
                burstTimer: 0,
                sniperAimTimer: 0,
                meleeChargeWindup: 0,
                flinchTimer: 0,
                hitFlash: 0,
                // External knockback velocity (from Impulse ability or Apex armor wave!)
                knockVel: new THREE.Vector3(),
                burnTimer: 0,
                burnTick: 0,
                polymerCoatTimer: 0,
                shockTimer: 0,
                freezeTimer: 0,
                telekinesisTimer: 0,
                telekinesisSlammed: false,
                dying: false,
                deathTimer: 0,
                deathSpinDir: Math.random() < 0.5 ? 1 : -1,
                deathBurstDone: false,
                walkPhase: Math.random() * Math.PI * 2,
                lastStepSign: 1,
                _losTimer: 0,
                _cachedLOS: false,
                _structTimer: 0,
                _cachedBlockingStruct: null,
                _turretScanTimer: 0,
                _cachedTurret: null,
                _animLodTick: 0,
                _lastProgX: sx,
                _lastProgZ: sz,
                _progTimer: 0.25,
                _stuckStrikes: 0,
                _unstuckTimer: 0,
                _unstuckDirX: 0,
                _unstuckDirZ: 0,
                _doorTimer: 0,
                _turretIgnoreTimer: 0,
                _medicTimer: 1.6 + Math.random() * 1.2,
                _shieldedTimer: 0,
                _revealTimer: 0
            };

            if (gravRing) gravRing.userData.noHitbox = true;
            if (medicHalo) medicHalo.userData.noHitbox = true;
            if (shieldAuraRing) shieldAuraRing.userData.noHitbox = true;
            for (let tIdx = 0; tIdx < thrusterGlows.length; tIdx++) thrusterGlows[tIdx].userData.noHitbox = true;
            coreFrame.userData.noHitbox = true;
            iceShell.userData.noHitbox = true;
            if (bossRing) bossRing.userData.noHitbox = true;
            if (bossOuterRing) bossOuterRing.userData.noHitbox = true;

            if (XB.mergeStaticGeometries && !this._disableBoneMerge) {
                if (!this._boneGeoCache) this._boneGeoCache = new Map();
                const keepAnimated = new Set([coreGlow, backTurbine, ammoDrum, gunBarrelsR, gunBarrelsL, sawL, sawR, bombCore, gravRing, medicHalo, shieldAuraRing, iceShell, bossRing, bossOuterRing]);
                for (let tIdx = 0; tIdx < thrusterGlows.length; tIdx++) keepAnimated.add(thrusterGlows[tIdx]);

                const pivots = [
                    hipPivot,
                    torsoPivot,
                    headGroup,
                    armL,
                    armR,
                    legL.legPivot,
                    legL.shinPivot,
                    legR.legPivot,
                    legR.shinPivot
                ];
                const matRoleIds = new Map();
                matRoleIds.set(skinMat, 'skin');
                matRoleIds.set(armorMat, 'armor');
                matRoleIds.set(armorTrimMat, 'trim');
                matRoleIds.set(servoMat, 'servo');
                matRoleIds.set(eyeMat, 'eye');

                for (let pi = 0; pi < pivots.length; pi++) {
                    const piv = pivots[pi];
                    if (!piv || !piv.children || piv.children.length < 2) continue;
                    const buckets = new Map();
                    for (let ci = 0; ci < piv.children.length; ci++) {
                        const ch = piv.children[ci];
                        if (!ch.isMesh || keepAnimated.has(ch) || !ch.geometry || !ch.geometry.attributes || !ch.geometry.attributes.position) continue;
                        const role = matRoleIds.get(ch.material) || 'other';
                        if (role === 'other') continue;
                        const hp = ch.userData.hitPart || 'body';
                        const isSh = ch.userData.isEnemyShield ? 1 : 0;
                        const noHb = ch.userData.noHitbox ? 1 : 0;
                        const cs = ch.castShadow ? 1 : 0;
                        const bKey = `${role}|${hp}|${isSh}|${noHb}|${cs}`;
                        let b = buckets.get(bKey);
                        if (!b) {
                            b = { material: ch.material, hitPart: hp, isShield: Boolean(isSh), noHitbox: Boolean(noHb), castShadow: Boolean(cs), bKey, meshes: [] };
                            buckets.set(bKey, b);
                        }
                        b.meshes.push(ch);
                    }
                    buckets.forEach(b => {
                        if (b.meshes.length < 2) return;
                        const cacheKey = `${type}_${pi}_${b.bKey}`;
                        let mergedGeo = this._boneGeoCache.get(cacheKey);
                        if (!mergedGeo) {
                            const entries = [];
                            for (let mi = 0; mi < b.meshes.length; mi++) {
                                const m = b.meshes[mi];
                                if (typeof m.updateMatrix === 'function') m.updateMatrix();
                                entries.push({ geometry: m.geometry, matrix: m.matrix });
                            }
                            mergedGeo = XB.mergeStaticGeometries(entries);
                            if (mergedGeo) this._boneGeoCache.set(cacheKey, mergedGeo);
                        }
                        if (!mergedGeo) return;
                        const combined = new THREE.Mesh(mergedGeo, b.material);
                        combined.castShadow = b.castShadow;
                        combined.userData.hitPart = b.hitPart;
                        if (b.isShield) combined.userData.isEnemyShield = true;
                        if (b.noHitbox) combined.userData.noHitbox = true;
                        piv.add(combined);
                        for (let mi = 0; mi < b.meshes.length; mi++) {
                            piv.remove(b.meshes[mi]);
                        }
                    });
                }
            }

            const skinMeshes = [];
            const hitMeshes = [];
            group.traverse(child => {
                if (child.isMesh) {
                    child.userData.alien = alienObj;
                    if (child.material === skinMat) skinMeshes.push(child);
                    if (!child.userData.noHitbox) hitMeshes.push(child);
                    if (!child.userData.isEnemyShield && !child.userData.hitPart) {
                        child.userData.hitPart = 'body';
                    }
                }
            });
            alienObj.isCloakerSkin = isCloakerSkin;
            alienObj.skinMeshes = skinMeshes;
            alienObj.hitMeshes = hitMeshes;
            alienObj._emHex = base.bodyColor;
            alienObj._emInt = 0.15;

            this.scene.add(group);
            this.aliens.push(alienObj);
            return alienObj;
        }

        _setAlienEmissive(a, hex, intensity) {
            if (a._emHex === hex && Math.abs((a._emInt || 0) - intensity) < 0.02) return;
            a._emHex = hex;
            a._emInt = intensity;
            if (a.isCloakerSkin) {
                if (a.skinMat.emissive && a.skinMat.emissive.setHex) a.skinMat.emissive.setHex(hex);
                a.skinMat.emissiveIntensity = intensity;
                return;
            }
            const qInt = Math.round(intensity * 10) / 10;
            const key = `skin_${a.cfg.bodyColor}_${hex}_${qInt}`;
            const mat = this._getMat(key, () => new THREE.MeshStandardMaterial({
                color: a.cfg.bodyColor,
                roughness: 0.34,
                metalness: 0.58,
                emissive: hex,
                emissiveIntensity: qInt
            }));
            if (a.skinMat !== mat) {
                a.skinMat = mat;
                if (a.skinMeshes) {
                    for (let i = 0; i < a.skinMeshes.length; i++) {
                        a.skinMeshes[i].material = mat;
                    }
                }
            }
        }

        update(rawDt, playerPos, playerVel, combatCtx) {
            const { timeStopActive, timeSlowActive, onDamageAlien, onDamagePlayer, spawnParticles, spawnShockwave } = combatCtx;

            const aiTimeScale = timeStopActive ? 0.0 : (timeSlowActive ? 0.22 : 1.0);
            const dt = rawDt * aiTimeScale;
            this._rebuildAlienGrid();

            this.flowUpdateTimer -= rawDt;
            if (this.flowUpdateTimer <= 0) {
                this.flowUpdateTimer = 0.22;
                this.map.computeFlowField(playerPos.x, playerPos.z);
            }

            const flowVec = this._vFlow;
            const realPlayerPos = playerPos;
            const realPlayerVel = playerVel;

            for (let i = this.aliens.length - 1; i >= 0; i--) {
                const a = this.aliens[i];
                const pos = a.group.position;

                // 1. Kinetic Mechanical Death Disassembly Animation
                if (a.dying) {
                    if (a.laserLine) a.laserLine.visible = false;
                    a.deathTimer -= rawDt;
                    const p = Math.min(1, Math.max(0, 1 - a.deathTimer / 0.65));
                    a.torsoPivot.rotation.x = a.baseLean + p * 1.55;
                    a.torsoPivot.rotation.z += a.deathSpinDir * rawDt * 2.2;
                    a.hipPivot.position.y = Math.max(0.18, 1.08 - p * 0.94);
                    a.headGroup.position.y += rawDt * (3.6 - p * 5.2);
                    a.headGroup.position.x += a.deathSpinDir * rawDt * 1.3;
                    a.headGroup.rotation.z += a.deathSpinDir * rawDt * 8.5;
                    a.armL.rotation.x -= rawDt * 3.8;
                    a.armR.rotation.x += rawDt * 3.4;
                    if (p > 0.35 && !a.deathBurstDone) {
                        a.deathBurstDone = true;
                        spawnParticles(this._vTmp.set(pos.x, pos.y + 1.1, pos.z), 0xf97316, 10, 8);
                    }
                    if (p > 0.72) {
                        const shrink = 1 - (p - 0.72) / 0.28;
                        a.group.scale.setScalar(a.baseScale * Math.max(0.05, shrink));
                    }
                    if (a.deathTimer <= 0) {
                        if (a.laserLine) this.scene.remove(a.laserLine);
                        this.scene.remove(a.group);
                        this.aliens.splice(i, 1);
                    }
                    continue;
                }

                // 2. Time Stop (0.0x)
                if (timeStopActive) {
                    let intens = 0.42;
                    if (a.hitFlash > 0) {
                        a.hitFlash -= rawDt;
                        intens = 1.6;
                    }
                    this._setAlienEmissive(a, 0xfacc15, intens);
                    continue;
                }

                // 3. Apply Knockback Velocity (with Wall Crush Bonus Damage!)
                if (a.knockVel.lengthSq() > 0.2) {
                    pos.x += a.knockVel.x * dt;
                    pos.z += a.knockVel.z * dt;
                    a.knockVel.multiplyScalar(Math.exp(-5.5 * dt));

                    const preClampX = pos.x;
                    const preClampZ = pos.z;
                    this._resolveAlienCollisions(pos, a.radius);
                    const wallImpact = Math.hypot(pos.x - preClampX, pos.z - preClampZ);
                    if (wallImpact > 0.12 && a.knockVel.length() > 8.0) {
                        a.knockVel.set(0, 0, 0);
                        const crushDmg = 55;
                        const cPos = pos.clone().add(new THREE.Vector3(0, 1.4, 0));
                        spawnParticles(cPos, 0x38bdf8, 10, 8);
                        if (onDamageAlien(a, crushDmg, cPos, 0x38bdf8, false)) continue;
                    }
                }

                // 4. Telekinesis Lift & Slam
                if (a.telekinesisTimer > 0) {
                    a.telekinesisTimer -= dt;
                    if (a.laserLine) a.laserLine.visible = false;
                    if (a.telekinesisTimer > 0.35) {
                        const targetY = 4.6 + Math.sin(performance.now() * 0.008 + i) * 0.5;
                        pos.y += (targetY - pos.y) * Math.min(1, dt * 6.5);
                        a.torsoPivot.rotation.x = -0.35;
                        a.armL.rotation.x = -2.2;
                        a.armR.rotation.x = -2.2;
                    } else {
                        pos.y = Math.max(0, pos.y - 38 * dt);
                        if (pos.y <= 0.05 && !a.telekinesisSlammed) {
                            a.telekinesisSlammed = true;
                            pos.y = 0;
                            spawnParticles(this._vTmp.set(pos.x, pos.y + 0.6, pos.z), 0x4ade80, 14, 9);
                            onDamageAlien(a, a.cfg.isBoss ? 105 : 145, pos.clone().add(new THREE.Vector3(0, 1.2, 0)), 0x4ade80, false);
                        }
                    }
                    continue;
                }

                // 5. Cryo Freeze
                if (a.freezeTimer > 0) {
                    a.freezeTimer -= dt;
                    if (a.laserLine) a.laserLine.visible = false;
                    a.iceShell.visible = true;
                    let fInt = 0.65;
                    if (a.hitFlash > 0) {
                        a.hitFlash -= rawDt;
                        fInt = 1.6;
                    }
                    this._setAlienEmissive(a, 0x67e8f9, fInt);
                    if (a.freezeTimer <= 0) {
                        a.iceShell.visible = false;
                        this._setAlienEmissive(a, a.cfg.bodyColor, a.baseEmissive);
                    }
                    continue;
                } else if (a.iceShell.visible) {
                    a.iceShell.visible = false;
                }

                // 6. Status Effects
                let slowMult = 1.0;
                if (a.shockTimer > 0) {
                    a.shockTimer -= dt;
                    slowMult = 0.45;
                }
                if (a.polymerCoatTimer > 0) a.polymerCoatTimer -= dt;
                if (a.burnTimer > 0) {
                    a.burnTimer -= dt;
                    a.burnTick += dt;
                    this._setAlienEmissive(a, 0xff5722, 0.85);
                    if (a.burnTick >= 0.35) {
                        a.burnTick = 0;
                        const center = this._vTmp.set(pos.x, pos.y + 1.4, pos.z);
                        spawnParticles(center, 0xff6b00, 2, 3.5);
                        const killed = onDamageAlien(a, a.polymerCoatTimer > 0 ? 16 : 9.5, center, 0xff5722, false);
                        if (killed) continue;
                    }
                    if (a.burnTimer <= 0) {
                        this._setAlienEmissive(a, a.cfg.bodyColor, a.baseEmissive);
                    }
                } else if (a.hitFlash > 0) {
                    a.hitFlash -= rawDt;
                    if (a.hitFlash > 0) {
                        this._setAlienEmissive(a, a.cfg.bodyColor, 1.5);
                    } else {
                        this._setAlienEmissive(a, a.cfg.bodyColor, a.baseEmissive);
                    }
                } else if (timeSlowActive) {
                    this._setAlienEmissive(a, 0x6ee7b7, 0.28);
                } else {
                    this._setAlienEmissive(a, a.cfg.bodyColor, a.baseEmissive);
                }

                if (a.bossRing) a.bossRing.rotation.z += dt * 2.2;
                if (a._shieldedTimer > 0) a._shieldedTimer = Math.max(0, a._shieldedTimer - dt);
                if (a._revealTimer > 0) a._revealTimer = Math.max(0, a._revealTimer - dt);
                if (a._turretIgnoreTimer > 0) a._turretIgnoreTimer = Math.max(0, a._turretIgnoreTimer - dt);
                if (a._flankLockTimer > 0) a._flankLockTimer = Math.max(0, a._flankLockTimer - dt);
                if (a._pushOverrideTimer > 0) a._pushOverrideTimer = Math.max(0, a._pushOverrideTimer - dt);
                a._noShotTime = (a._noShotTime || 0) + dt;

                // Squad Support Abilities (Medic Repair Pulse & Shield Projector Aura)
                this._updateSupportAbilities(a, pos, dt, combatCtx);

                // 7. Movement & Strict 3-Tier Tactical AI:
                //    Priority 1: Player (always first whenever nearby or reachable)
                //    Priority 2: Player-built Structures blocking path/LOS
                //    Priority 3: Player Turrets (only when player is distant & turret is much closer/unguarded)
                const dmgTurretFn = combatCtx.onDamageTurret || (combatCtx.building ? (tr, d, att) => combatCtx.building.damageTurret(tr, d, att, combatCtx) : null);
                const enemyHeight = 2.45 * a.baseScale;
                let playerPos = realPlayerPos;
                let playerVel = realPlayerVel;
                let targetTurret = null;
                const dReal = Math.hypot(realPlayerPos.x - pos.x, realPlayerPos.z - pos.z);
                const playerCloseOverride = dReal <= (a.cfg.isTurretHunter ? 16 : 28);
                if (playerCloseOverride && (a.aggroTurret || a._cachedTurret)) {
                    a.aggroTurret = null;
                    a._cachedTurret = null;
                }
                const getTurretCoords = (t) => (t.pos || (t.group && t.group.position) || { x: t.x || 0, y: t.y || 0, z: t.z || 0 });
                if (!a.exitingDoor && !playerCloseOverride && a._turretIgnoreTimer <= 0 && combatCtx.turrets && combatCtx.turrets.length > 0) {
                    const maxTurretScan = a.cfg.isTurretHunter ? Math.min(42, a.cfg.turretAggroRange || 42) : 26;
                    if (a.aggroTurret && a.aggroTurret.hp > 0 && !a.aggroTurret._destroyed) {
                        const tp = getTurretCoords(a.aggroTurret);
                        const dyAggro = tp.y - pos.y;
                        const dAggro = Math.hypot(tp.x - pos.x, tp.z - pos.z);
                        const reachableY = !a.ranged ? (dyAggro <= 2.15 && dyAggro >= -3.0) : (dyAggro <= 6.5 && dyAggro >= -4.0);
                        if (reachableY && dAggro <= maxTurretScan && dAggro * 1.30 < dReal) targetTurret = a.aggroTurret;
                        else a.aggroTurret = null;
                    } else {
                        a.aggroTurret = null;
                    }
                    if (!targetTurret) {
                        a._turretScanTimer -= rawDt;
                        if (a._turretScanTimer <= 0 || (a._cachedTurret && (a._cachedTurret.hp <= 0 || a._cachedTurret._destroyed))) {
                            a._turretScanTimer = 0.24 + Math.random() * 0.08;
                            a._cachedTurret = null;
                            let bestDist = Infinity;
                            let turretLosChecks = 0;
                            // Priority 3: only peel onto a reachable, visible turret when player is distant
                            const prioDist = Math.min(maxTurretScan, dReal * 0.65);
                            const checkCandTurret = (t) => {
                                if (!t || t.hp <= 0 || t._destroyed) return;
                                const tp = getTurretCoords(t);
                                const dyTur = tp.y - pos.y;
                                if (!a.ranged ? (dyTur > 2.15 || dyTur < -3.0) : (dyTur > 6.5 || dyTur < -4.0)) return;
                                const dtTur = Math.hypot(tp.x - pos.x, tp.z - pos.z);
                                if (dtTur >= bestDist || dtTur >= prioDist) return;
                                if (turretLosChecks < 6 && (dtTur > 5.0 || a.ranged)) {
                                    turretLosChecks++;
                                    if (!this.map.hasLineOfSight(pos.x, pos.y + 1.5 * a.baseScale, pos.z, tp.x, tp.y + 1.15, tp.z, true)) return;
                                }
                                bestDist = dtTur;
                                a._cachedTurret = t;
                            };
                            if (combatCtx.building && typeof combatCtx.building.forEachTurretInRadius === 'function') {
                                combatCtx.building.forEachTurretInRadius(pos.x, pos.z, prioDist, checkCandTurret);
                            } else {
                                for (let ti = 0; ti < combatCtx.turrets.length; ti++) checkCandTurret(combatCtx.turrets[ti]);
                            }
                        }
                        if (a._cachedTurret && a._cachedTurret.hp > 0 && !a._cachedTurret._destroyed) {
                            const tp = getTurretCoords(a._cachedTurret);
                            const dyCached = tp.y - pos.y;
                            const dtTur = Math.hypot(tp.x - pos.x, tp.z - pos.z);
                            const reachableCached = !a.ranged ? (dyCached <= 2.15 && dyCached >= -3.0) : (dyCached <= 6.5 && dyCached >= -4.0);
                            if (reachableCached && dtTur * 1.35 < dReal) targetTurret = a._cachedTurret;
                            else a._cachedTurret = null;
                        }
                    }
                    if (targetTurret) {
                        const tp = getTurretCoords(targetTurret);
                        this._vTurret.set(tp.x, tp.y, tp.z);
                        playerPos = this._vTurret;
                        playerVel = this._zeroVel;
                    }
                }
                const toPlayer = this._vToP.set(playerPos.x - pos.x, 0, playerPos.z - pos.z);
                const distToPlayer = toPlayer.length();
                if (distToPlayer > 0.01) toPlayer.divideScalar(distToPlayer);

                // Adaptive Stealth Cloak for Stalker Bots
                if (a.cfg.isCloaker) {
                    const reveal = distToPlayer < 12.5 || a._revealTimer > 0 || a.hitFlash > 0 || a.attackWindup > 0;
                    const wantOp = reveal ? 1.0 : 0.22;
                    a.skinMat.opacity += (wantOp - a.skinMat.opacity) * Math.min(1, rawDt * 8);
                }

                const moveDir = this._vMove.set(0, 0, 0);
                let moving = false;
                let wantsMove = false;
                const effSpeed = a.speed * slowMult;

                if (a.exitingDoor) {
                    a._doorTimer += dt;
                    a.exitingDoor.openTimer = Math.max(a.exitingDoor.openTimer, 1.0);
                    const exitTargetX = a.exitingDoor.x + a.flankSign * 1.4;
                    const exitTargetZ = a.exitingDoor.exitZ;
                    moveDir.set(exitTargetX - pos.x, 0, exitTargetZ - pos.z);
                    if (moveDir.lengthSq() > 0.25) {
                        moveDir.normalize();
                        pos.x += moveDir.x * Math.max(effSpeed, 7.8) * dt;
                        pos.z += moveDir.z * Math.max(effSpeed, 7.8) * dt;
                        pos.x = Math.max(a.exitingDoor.x - 3.6, Math.min(a.exitingDoor.x + 3.6, pos.x));
                        moving = true;
                        a.group.rotation.y = Math.atan2(moveDir.x, moveDir.z);
                    }
                    if (pos.z >= a.exitingDoor.exitZ - 0.5 || a._doorTimer > 2.8) {
                        a.exitingDoor = null;
                    }
                } else {
                    a._losTimer -= rawDt;
                    if (a._losTimer <= 0 || a.sniperAimTimer > 0) {
                        a._losTimer = 0.09 + Math.random() * 0.04;
                        const muzzleY = pos.y + 1.62 * a.baseScale;
                        let clearLOS = false;
                        if (distToPlayer < 78) {
                            clearLOS = this.map.hasLineOfSight(
                                pos.x, muzzleY, pos.z,
                                playerPos.x, playerPos.y + 1.42, playerPos.z,
                                true
                            ) || this.map.hasLineOfSight(
                                pos.x, pos.y + 1.25 * a.baseScale, pos.z,
                                playerPos.x, playerPos.y + 1.05, playerPos.z,
                                true
                            );
                        }
                        a._cachedLOS = clearLOS;
                    }
                    const hasLOS = a._cachedLOS;

                    if (a.ranged && a._noShotTime > 2.1 && a._pushOverrideTimer <= 0) {
                        a._pushOverrideTimer = 1.9;
                    }

                    const desiredDist = a.ranged
                        ? (a.cfg.isSniper ? 26 : (a.cfg.isGrenadier || a.cfg.isRocketUnit ? 18 : 13.5))
                        : (a.attackRange - 0.6);

                    // Check if a player-crafted fortification blocks immediate path forward (staggered)
                    if (a._cachedBlockingStruct && a._cachedBlockingStruct.hp <= 0) {
                        a._cachedBlockingStruct = null;
                        a._structTimer = 0;
                    }
                    a._structTimer -= rawDt;
                    if (a._structTimer <= 0) {
                        a._structTimer = 0.12 + Math.random() * 0.04;
                        a._cachedBlockingStruct = null;
                        if (combatCtx.building && combatCtx.building.structures.length > 0) {
                            const probeDist = a.radius + (a.ranged && !hasLOS ? 3.5 : 2.6);
                            let probe = this.map.segmentHitsObstacle(
                                pos.x, pos.y + 0.85, pos.z,
                                pos.x + toPlayer.x * probeDist, pos.y + 0.85, pos.z + toPlayer.z * probeDist,
                                { expand: 0.28 }
                            );
                            if (!(probe.hit && probe.box && probe.box.structureRef)) {
                                probe = this.map.segmentHitsObstacle(
                                    pos.x, pos.y + 1.35, pos.z,
                                    pos.x + toPlayer.x * probeDist, pos.y + 1.35, pos.z + toPlayer.z * probeDist,
                                    { expand: 0.28 }
                                );
                            }
                            if (probe.hit && probe.box && probe.box.structureRef) {
                                a._cachedBlockingStruct = probe.box.structureRef;
                            }
                        }
                    }
                    const blockingStruct = a._cachedBlockingStruct;

                    // Evasive weave only when in direct open-sight combat
                    const isAimedAt = hasLOS && playerVel && combatCtx.cameraDir
                        ? combatCtx.cameraDir.dot(this._vTmp.set(pos.x - playerPos.x, 0, pos.z - playerPos.z).normalize()) > 0.94
                        : false;
                    if (hasLOS && a.ranged && distToPlayer <= desiredDist && isAimedAt && a.strafeTimer > 0.7) {
                        a.strafeTimer = 0.55;
                    }

                    if (a.meleeChargeWindup > 0) {
                        a.meleeChargeWindup -= dt;
                        if (a.meleeChargeWindup <= 0) {
                            spawnShockwave(this._vTmp.set(pos.x, pos.y + 0.3, pos.z), 6.2, 0xf97316, 0.35);
                            this.sound.playGiantStomp(1.0);
                            if (targetTurret && dmgTurretFn && distToPlayer <= 6.8 && Math.abs(playerPos.y - pos.y) < 4.5) {
                                dmgTurretFn(targetTurret, a.damage * (a.cfg.turretDmgMult || 1.6), a);
                            }
                            const realDist = Math.hypot(realPlayerPos.x - pos.x, realPlayerPos.z - pos.z);
                            if (realDist <= 6.2 && Math.abs(realPlayerPos.y - pos.y) < 3.0 &&
                                this.map.hasLineOfSight(pos.x, pos.y + 1.0, pos.z, realPlayerPos.x, realPlayerPos.y + 1.0, realPlayerPos.z, true)) {
                                onDamagePlayer(a.damage, pos);
                            }
                            a.attackCooldown = 1.65;
                            a.attackWindup = 0.28;
                        }
                    } else if (blockingStruct) {
                        // Melee / Assault bots smash blocking Fortnite/Rust fortifications!
                        a.attackCooldown -= dt;
                        if (a.attackCooldown <= 0 && combatCtx.onDamageStructure) {
                            a.attackCooldown = 1.05;
                            a.attackWindup = 0.28;
                            combatCtx.onDamageStructure(blockingStruct, a.damage * 1.45, a);
                        }
                    } else if (a._unstuckTimer > 0) {
                        // Active anti-stuck radial escape burst toward clearest open lane!
                        a._unstuckTimer -= dt;
                        moveDir.set(a._unstuckDirX, 0, a._unstuckDirZ);
                        pos.x += moveDir.x * effSpeed * dt;
                        pos.z += moveDir.z * effSpeed * dt;
                        moving = true;
                        wantsMove = true;
                    } else if (distToPlayer > desiredDist || !hasLOS || a._pushOverrideTimer > 0) {
                        if (!hasLOS && !(targetTurret && hasLOS) && this.map.sampleFlowDirection(pos.x, pos.z, flowVec)) {
                            // Follow clean BFS flow-field path around walls without side-to-side strafe jitter
                            moveDir.copy(flowVec);
                        } else {
                            moveDir.copy(toPlayer);
                            if (hasLOS && !a.ranged && distToPlayer > 5.5 && distToPlayer < 36.0) {
                                const weaveWeight = isAimedAt ? 0.56 : (a.cfg.role === 'tank' ? 0.14 : 0.34);
                                const perpX = -toPlayer.z * a.flankSign;
                                const perpZ = toPlayer.x * a.flankSign;
                                moveDir.x += perpX * weaveWeight;
                                moveDir.z += perpZ * weaveWeight;
                                moveDir.normalize();
                            } else if (hasLOS && a.ranged && distToPlayer > 11.0 && a.formationBias) {
                                const perpX = -toPlayer.z * a.formationBias;
                                const perpZ = toPlayer.x * a.formationBias;
                                moveDir.x += perpX;
                                moveDir.z += perpZ;
                                moveDir.normalize();
                            }
                        }
                        this._steerAroundObstacles(a, pos, moveDir, rawDt);
                        pos.x += moveDir.x * effSpeed * dt;
                        pos.z += moveDir.z * effSpeed * dt;
                        moving = true;
                        wantsMove = true;
                    } else if (a.ranged && !a.sniperAimTimer) {
                        a.strafeTimer -= dt;
                        if (a.strafeTimer <= 0) {
                            a.strafeTimer = 1.6 + Math.random() * 1.4;
                            a.strafeSign *= -1;
                        }
                        const perpX = -toPlayer.z * a.strafeSign;
                        const perpZ = toPlayer.x * a.strafeSign;
                        const sideProbeDist = a.radius + 2.1;
                        const sideBlocked = this.map.segmentHitsObstacle(
                            pos.x, pos.y + 0.85, pos.z,
                            pos.x + perpX * sideProbeDist, pos.y + 0.85, pos.z + perpZ * sideProbeDist,
                            { checkEnemyBlock: true, earlyExit: true }
                        ).hit;
                        if (sideBlocked) {
                            a.strafeSign *= -1;
                        }
                        const effPerpX = -toPlayer.z * a.strafeSign;
                        const effPerpZ = toPlayer.x * a.strafeSign;
                        if (distToPlayer > 9.5) {
                            // Keep advancing diagonally toward player instead of stalling behind cover
                            moveDir.set(toPlayer.x * 0.52 + effPerpX * 0.82, 0, toPlayer.z * 0.52 + effPerpZ * 0.82);
                        } else {
                            moveDir.set(effPerpX, 0, effPerpZ);
                            if (distToPlayer < 7.5) {
                                const backProbeDist = a.radius + 2.0;
                                const backBlocked = this.map.segmentHitsObstacle(
                                    pos.x, pos.y + 0.85, pos.z,
                                    pos.x - toPlayer.x * backProbeDist, pos.y + 0.85, pos.z - toPlayer.z * backProbeDist,
                                    { checkEnemyBlock: true, earlyExit: true }
                                ).hit;
                                if (!backBlocked) {
                                    moveDir.x -= toPlayer.x * 0.65;
                                    moveDir.z -= toPlayer.z * 0.65;
                                }
                            }
                        }
                        moveDir.normalize();
                        this._steerAroundObstacles(a, pos, moveDir, rawDt);
                        pos.x += moveDir.x * effSpeed * 0.88 * dt;
                        pos.z += moveDir.z * effSpeed * 0.88 * dt;
                        moving = true;
                        wantsMove = true;
                    }

                    // Anti-Stuck Progress Monitor (prevents ever wedging on corners/pillars/ramps)
                    this._updateStuckRecovery(a, pos, effSpeed, dt, wantsMove, targetTurret, moveDir);

                    // Leaper / Phantom Jump (over open ground OR vaulting low walls!)
                    if (a.cfg.canLeap && !a.inAir && hasLOS && distToPlayer > 7.5 && distToPlayer < 24.0) {
                        a.leapCooldown -= dt;
                        if (a.leapCooldown <= 0) {
                            a.leapCooldown = 3.8 + Math.random() * 1.8;
                            a.inAir = true;
                            a.leapVy = 12.4;
                        }
                    }

                    if (a.inAir) {
                        a.leapVy -= 25.0 * dt;
                        pos.y += a.leapVy * dt;
                        pos.x += toPlayer.x * effSpeed * 1.35 * dt;
                        pos.z += toPlayer.z * effSpeed * 1.35 * dt;
                        const landFloorY = this.map.getFloorHeightAt(pos.x, pos.z, pos.y);
                        if (pos.y <= landFloorY) {
                            pos.y = landFloorY;
                            a.inAir = false;
                            a.leapVy = 0;
                        }
                    } else if (typeof this.map.getFloorHeightAt === 'function' && (((a._floorTick = ((a._floorTick || 0) + 1) & 1) === 0) || pos.y > 0.05)) {
                        // Smooth Ramp & Bridge Climbing so robots chase up 2nd/3rd tiers & player ramps!
                        const floorY = this.map.getFloorHeightAt(pos.x, pos.z, pos.y + 0.45);
                        if (floorY > pos.y) {
                            pos.y = Math.min(floorY, pos.y + dt * 9.5);
                        } else if (floorY < pos.y) {
                            pos.y = Math.max(floorY, pos.y - dt * 16.0);
                        }
                    }

                    const lookVec = (a.ranged && hasLOS && distToPlayer < a.attackRange)
                        ? toPlayer
                        : (moving ? moveDir : toPlayer);
                    const targetRot = Math.atan2(lookVec.x, lookVec.z);
                    let diff = targetRot - a.group.rotation.y;
                    while (diff > Math.PI) diff -= Math.PI * 2;
                    while (diff < -Math.PI) diff += Math.PI * 2;
                    a.group.rotation.y += diff * Math.min(1, dt * 10);

                    // Separation
                    for (let j = 0; j < this.aliens.length; j++) {
                        if (i === j) continue;
                        const other = this.aliens[j];
                        if (other.dying) continue;
                        const dx = pos.x - other.group.position.x;
                        const dz = pos.z - other.group.position.z;
                        const d2 = dx * dx + dz * dz;
                        const minSep = a.radius + other.radius + 0.42;
                        if (d2 > 0.001 && d2 < minSep * minSep) {
                            const d = Math.sqrt(d2);
                            const push = (minSep - d) * 3.6 * dt;
                            pos.x += (dx / d) * push;
                            pos.z += (dz / d) * push;
                        }
                    }

                    // Strict 2-pass Wall + Crafted Fortification + Ramp Collision!
                    this._resolveAlienCollisions(pos, a.radius, enemyHeight);

                    // Attack Execution (Strict LOS Enforced — NEVER shoots through walls!)
                    a.attackCooldown -= dt;
                    if (a.burstLeft > 0) {
                        if (!hasLOS) {
                            a.burstLeft = 0;
                        } else {
                            a.burstTimer -= dt;
                            if (a.burstTimer <= 0) {
                                const bKind = a.cfg.isLaserSweeper ? 'laser' : (a.cfg.isPyroUnit ? 'pyro' : 'mg');
                                this._fireEnemyProjectile(a, playerPos, playerVel, bKind);
                                a.burstLeft--;
                                a.burstTimer = a.cfg.mgBurstInterval || 0.1;
                                a.attackWindup = 0.12;
                                if (a.burstLeft <= 0) {
                                    a.attackCooldown = (a.cfg.mgCooldown || 1.65) * (a.cdMult || 1);
                                }
                            }
                        }
                    } else if (a.cfg.isSniper && a.sniperAimTimer > 0) {
                        if (!hasLOS) {
                            a.sniperAimTimer = 0;
                            if (a.laserLine) a.laserLine.visible = false;
                        } else {
                            a.sniperAimTimer -= dt;
                            if (a.laserLine) {
                                a.laserArr[0] = pos.x;
                                a.laserArr[1] = pos.y + 1.85 * a.baseScale;
                                a.laserArr[2] = pos.z;
                                a.laserArr[3] = playerPos.x;
                                a.laserArr[4] = playerPos.y + 1.35;
                                a.laserArr[5] = playerPos.z;
                                a.laserPosAttr.needsUpdate = true;
                                a.laserLine.visible = true;
                            }
                            if (a.sniperAimTimer <= 0) {
                                if (a.laserLine) a.laserLine.visible = false;
                                if (a.cfg.isLaserSweeper) {
                                    a.burstLeft = 3;
                                    a.burstTimer = 0;
                                    a.cfg.mgBurstInterval = 0.11;
                                    a.cfg.mgCooldown = 2.0;
                                } else {
                                    this._fireEnemyProjectile(a, playerPos, playerVel, a.cfg.isRailEnforcer ? 'rail' : 'sniper');
                                    a.attackCooldown = (a.cfg.isRailEnforcer ? 2.1 : 2.6) * (a.cdMult || 1);
                                    a.attackWindup = 0.25;
                                }
                            }
                        }
                    } else if (a.cfg.isSapper && (blockingStruct || (distToPlayer <= 3.9 && Math.abs(playerPos.y - pos.y) < 4.4 && hasLOS))) {
                        spawnShockwave(this._vTmp.set(pos.x, pos.y + 0.6, pos.z), 5.8, 0xf43f5e, 0.36);
                        spawnParticles(this._vTmp.set(pos.x, pos.y + 0.8, pos.z), 0xf97316, 18, 11);
                        if (this.sound.playExplosion) this.sound.playExplosion();
                        if (blockingStruct && combatCtx.onDamageStructure) {
                            combatCtx.onDamageStructure(blockingStruct, a.damage * 2.5, a);
                        }
                        if (combatCtx.turrets && dmgTurretFn) {
                            const hitTurretSapper = (tr) => {
                                if (!tr || tr.hp <= 0 || tr._destroyed) return;
                                const tp = getTurretCoords(tr);
                                if (Math.hypot(tp.x - pos.x, tp.z - pos.z) <= 6.2 && Math.abs(tp.y - pos.y) < 4.8) {
                                    dmgTurretFn(tr, a.damage * (a.cfg.turretDmgMult || 2.8), a);
                                }
                            };
                            if (combatCtx.building && typeof combatCtx.building.forEachTurretInRadius === 'function') {
                                if (!this._sapperHitTurrets) this._sapperHitTurrets = [];
                                this._sapperHitTurrets.length = 0;
                                combatCtx.building.forEachTurretInRadius(pos.x, pos.z, 6.2, tr => this._sapperHitTurrets.push(tr));
                                for (let ti = 0; ti < this._sapperHitTurrets.length; ti++) hitTurretSapper(this._sapperHitTurrets[ti]);
                            } else {
                                for (let ti = combatCtx.turrets.length - 1; ti >= 0; ti--) hitTurretSapper(combatCtx.turrets[ti]);
                            }
                        }
                        const realDist = Math.hypot(realPlayerPos.x - pos.x, realPlayerPos.z - pos.z);
                        if (realDist <= 5.2 && Math.abs(realPlayerPos.y - pos.y) < 3.6) {
                            onDamagePlayer(a.damage * 1.15, pos);
                        }
                        a.hp = 0;
                        a.dying = true;
                        a.deathTimer = 0.35;
                        continue;
                    } else if (!blockingStruct && a.attackCooldown <= 0 && a.meleeChargeWindup <= 0) {
                        if (!a.ranged) {
                            const reach = a.attackRange + (targetTurret ? 1.35 : 0);
                            const yTol = targetTurret ? 4.4 : 3.0;
                            if (distToPlayer <= reach && Math.abs(playerPos.y - pos.y) < yTol && hasLOS) {
                                a._revealTimer = 1.4;
                                if (a.cfg.hasGroundSlam) {
                                    a.meleeChargeWindup = 0.36;
                                } else {
                                    if (targetTurret && dmgTurretFn) {
                                        dmgTurretFn(targetTurret, a.damage * (a.cfg.turretDmgMult || 1.45), a);
                                        if (a.cfg.isTurretHunter || a.cfg.isShockUnit) {
                                            spawnShockwave(this._vTmp.set(pos.x, pos.y + 1.0, pos.z), 4.6, 0x22d3ee, 0.24);
                                        }
                                    } else if (!targetTurret) {
                                        onDamagePlayer(a.damage, pos, a.cfg.isShockUnit ? { empDrain: 4 } : null);
                                    }
                                    a.attackCooldown = (a.type === 'shieldbearer' ? 1.2 : (a.cfg.isBerserker ? 0.65 : 0.92)) * (a.cdMult || 1);
                                    a.attackWindup = 0.28;
                                }
                            }
                        } else if (a.cfg.isSniper && hasLOS && distToPlayer <= a.attackRange) {
                            a.sniperAimTimer = (a.cfg.isRailEnforcer || a.cfg.isLaserSweeper ? 0.65 : 0.85) * (a.cdMult || 1);
                        } else if ((a.cfg.isGunner || a.cfg.isPyroUnit) && hasLOS && distToPlayer <= a.attackRange) {
                            if (a.cfg.isBoss && distToPlayer <= 6.2) {
                                a.meleeChargeWindup = 0.36;
                            } else if ((a.type === 'dreadnought' || a.type === 'apex_juggernaut') && distToPlayer > 9.0 && Math.random() < 0.30) {
                                this._fireEnemyProjectile(a, playerPos, playerVel, 'grenade');
                                a.attackCooldown = 1.7 * (a.cdMult || 1);
                                a.attackWindup = 0.28;
                            } else {
                                a.burstLeft = a.cfg.mgBurstCount || 5;
                                a.burstTimer = 0;
                            }
                        } else if (a.cfg.isGrenadier && distToPlayer <= a.attackRange && distToPlayer > 7.5 && hasLOS) {
                            this._fireEnemyProjectile(a, playerPos, playerVel, 'grenade');
                            if (a.cfg.isHeavyMortar) {
                                this._fireEnemyProjectile(a, { x: playerPos.x + (Math.random() - 0.5) * 6.5, y: playerPos.y, z: playerPos.z + (Math.random() - 0.5) * 6.5 }, playerVel, 'grenade');
                            }
                            a.attackCooldown = 2.65 * (a.cdMult || 1);
                            a.attackWindup = 0.3;
                        } else if (a.cfg.isRocketUnit && distToPlayer <= a.attackRange && hasLOS) {
                            this._fireEnemyProjectile(a, playerPos, playerVel, 'rocket');
                            a.attackCooldown = 2.15 * (a.cdMult || 1);
                            a.attackWindup = 0.3;
                        } else if (distToPlayer <= a.attackRange && hasLOS) {
                            if (a.cfg.isBoss && distToPlayer <= 5.5) {
                                a.meleeChargeWindup = 0.36;
                            } else {
                                const projKind = a.cfg.isCryoUnit ? 'cryo'
                                    : (a.cfg.isEmpDisruptor ? 'emp'
                                        : (a.cfg.isGravityUnit ? 'gravity'
                                            : (a.cfg.isAcidUnit ? 'acid' : 'plasma')));
                                this._fireEnemyProjectile(a, playerPos, playerVel, projKind);
                                a.attackCooldown = (a.cfg.isBoss ? 1.45 : (a.cfg.isMedic ? 2.1 : 1.7)) * (a.cdMult || 1);
                                a.attackWindup = 0.25;
                            }
                        }
                    }
                }

                this._animateAlien(a, dt, moving, slowMult, distToPlayer);
            }
        }

        _updateSupportAbilities(a, pos, dt, combatCtx) {
            if (a.cfg.isShieldProjector) {
                a._auraTimer = (a._auraTimer || 0) - dt;
                if (a._auraTimer <= 0) {
                    a._auraTimer = 0.18;
                    for (let j = 0; j < this.aliens.length; j++) {
                        const other = this.aliens[j];
                        if (other === a || other.dying) continue;
                        const op = other.group.position;
                        if (Math.hypot(op.x - pos.x, op.z - pos.z) <= 8.5) {
                            other._shieldedTimer = Math.max(other._shieldedTimer || 0, 0.45);
                        }
                    }
                }
            }
            if (a.cfg.isMedic) {
                a._medicTimer -= dt;
                if (a._medicTimer <= 0) {
                    a._medicTimer = 2.6 * (a.cdMult || 1);
                    let healed = 0;
                    for (let j = 0; j < this.aliens.length && healed < 3; j++) {
                        const other = this.aliens[j];
                        if (other === a || other.dying || other.hp >= other.maxHp) continue;
                        const op = other.group.position;
                        if (Math.hypot(op.x - pos.x, op.z - pos.z) <= 14.5) {
                            other.hp = Math.min(other.maxHp, other.hp + Math.round(other.maxHp * 0.14));
                            healed++;
                            if (combatCtx.spawnParticles) {
                                combatCtx.spawnParticles(this._vTmp.set(op.x, op.y + 1.4, op.z), 0x4ade80, 5, 5);
                            }
                        }
                    }
                    if (healed > 0 && combatCtx.spawnShockwave) {
                        combatCtx.spawnShockwave(this._vTmp.set(pos.x, pos.y + 0.5, pos.z), 7.5, 0x4ade80, 0.28);
                    }
                }
            }
        }

        _steerAroundObstacles(a, pos, moveDir, rawDt) {
            if (a._steerHoldTimer > 0) {
                a._steerHoldTimer -= rawDt || 0.016;
                moveDir.set(a._steerDirX, 0, a._steerDirZ);
                return;
            }
            a._steerTimer = (a._steerTimer || 0) - (rawDt || 0.016);
            if (a._steerTimer > 0) return;
            a._steerTimer = 0.09 + Math.random() * 0.04;

            const probeY = pos.y + 0.72;
            const probeDist = a.radius + 1.55;
            const fwdProbe = this.map.segmentHitsObstacle(
                pos.x, probeY, pos.z,
                pos.x + moveDir.x * probeDist, probeY, pos.z + moveDir.z * probeDist,
                { checkEnemyBlock: true, expand: 0.15 }
            );
            if (!fwdProbe.hit) return;
            if (fwdProbe.box && fwdProbe.box.structureRef) return;

            if (a.cfg.canLeap && !a.inAir && a.leapCooldown <= 0 && fwdProbe.box && fwdProbe.box.maxY <= pos.y + 2.35) {
                a.inAir = true;
                a.leapVy = 12.0;
                a.leapCooldown = 3.5;
                return;
            }

            const baseAng = Math.atan2(moveDir.x, moveDir.z);
            const s = a.flankSign || 1;
            // Prioritize committed flank direction all the way around wall corners before trying opposite side
            const offsets = [0.48 * s, 0.92 * s, 1.38 * s, 1.80 * s, -0.85 * s, -1.38 * s, -1.80 * s];
            for (let k = 0; k < offsets.length; k++) {
                const ang = baseAng + offsets[k];
                const tx = Math.sin(ang);
                const tz = Math.cos(ang);
                const hit = this.map.segmentHitsObstacle(
                    pos.x, probeY, pos.z,
                    pos.x + tx * (probeDist + 1.15), probeY, pos.z + tz * (probeDist + 1.15),
                    { checkEnemyBlock: true, expand: 0.14, earlyExit: true }
                ).hit;
                if (!hit) {
                    if (k >= 4) a.flankSign = -s;
                    a._steerDirX = tx;
                    a._steerDirZ = tz;
                    a._steerHoldTimer = 0.58;
                    a._flankLockTimer = Math.max(a._flankLockTimer || 0, 2.0);
                    moveDir.set(tx, 0, tz);
                    return;
                }
            }
        }

        _updateStuckRecovery(a, pos, effSpeed, dt, wantsMove, targetTurret, fallbackDir) {
            if (!wantsMove || a.inAir || effSpeed < 0.5) {
                a._progTimer = 0.26;
                a._lastProgX = pos.x;
                a._lastProgZ = pos.z;
                return;
            }
            a._progTimer -= dt;
            if (a._progTimer > 0) return;
            a._progTimer = 0.26;
            const moved = Math.hypot(pos.x - a._lastProgX, pos.z - a._lastProgZ);
            a._lastProgX = pos.x;
            a._lastProgZ = pos.z;

            if (moved < Math.max(0.24, effSpeed * 0.08)) {
                a._stuckStrikes++;
                if (a._stuckStrikes >= 2) {
                    if ((a._flankLockTimer || 0) <= 0) {
                        a.flankSign *= -1;
                        a.strafeSign *= -1;
                        a._flankLockTimer = 2.0;
                    }
                    const baseAng = Math.atan2(fallbackDir.x || 0, fallbackDir.z || 1);
                    const s = a.flankSign;
                    const probeY = pos.y + 0.72;
                    const scan = [0.95 * s, 1.55 * s, 2.25 * s, -1.15 * s, -1.95 * s];
                    let escX = -fallbackDir.z * s;
                    let escZ = fallbackDir.x * s;
                    for (let k = 0; k < scan.length; k++) {
                        const ang = baseAng + scan[k];
                        const tx = Math.sin(ang);
                        const tz = Math.cos(ang);
                        if (!this.map.segmentHitsObstacle(pos.x, probeY, pos.z, pos.x + tx * (a.radius + 3.2), probeY, pos.z + tz * (a.radius + 3.2), { checkEnemyBlock: true, earlyExit: true }).hit) {
                            escX = tx;
                            escZ = tz;
                            break;
                        }
                    }
                    a._unstuckDirX = escX;
                    a._unstuckDirZ = escZ;
                    a._unstuckTimer = 0.92;
                    if (a.cfg.canLeap && !a.inAir && a.leapCooldown <= 0) {
                        a.inAir = true;
                        a.leapVy = 12.2;
                        a.leapCooldown = 3.2;
                    }
                    if (a._stuckStrikes >= 4 && targetTurret) {
                        a._turretIgnoreTimer = 3.2;
                        a.aggroTurret = null;
                        a._cachedTurret = null;
                    }
                }
            } else {
                a._stuckStrikes = 0;
            }
        }

        _animateAlien(a, dt, moving, slowMult, distToPlayer) {
            if (a.flinchTimer > 0) a.flinchTimer = Math.max(0, a.flinchTimer - dt);
            if (a.attackWindup > 0) a.attackWindup = Math.max(0, a.attackWindup - dt);

            if (distToPlayer > 34 && a.attackWindup <= 0 && a.burstLeft <= 0 && a.meleeChargeWindup <= 0) {
                if (((a._animLodTick = (a._animLodTick + 1) & 1) === 1)) {
                    if (moving) a.walkPhase += dt * a.strideFreq * slowMult;
                    return;
                }
            }

            const flinchBack = a.flinchTimer > 0 ? -Math.sin((a.flinchTimer / 0.16) * Math.PI) * 0.28 : 0;
            const strikeFwd = a.attackWindup > 0 ? Math.sin((a.attackWindup / 0.28) * Math.PI) * 0.45 : 0;

            if (a.inAir) {
                a.legL.legPivot.rotation.x = 0.65;
                a.legR.legPivot.rotation.x = -0.35;
                a.armL.rotation.x = -1.2;
                a.armR.rotation.x = -1.2;
                a.thrusterGlows.forEach(t => t.scale.setScalar(1.8));
                return;
            }
            a.thrusterGlows.forEach(t => t.scale.setScalar(0.9));

            // Heavy Brute Ground-Slam Windup Pose!
            if (a.meleeChargeWindup > 0) {
                const lift = Math.min(1, (0.36 - a.meleeChargeWindup) / 0.36);
                a.armL.rotation.x = -2.4 * lift;
                a.armR.rotation.x = -2.4 * lift;
                a.torsoPivot.rotation.x = a.baseLean - 0.3 * lift;
                return;
            }

            if (moving) {
                a.walkPhase += dt * a.strideFreq * slowMult;
                const s = Math.sin(a.walkPhase);
                const c = Math.cos(a.walkPhase);

                a.legL.legPivot.rotation.x = s * a.strideAmp;
                a.legR.legPivot.rotation.x = -s * a.strideAmp;
                a.legL.shinPivot.rotation.x = Math.max(0, -c) * (a.type === 'scout' || a.type === 'leaper' || a.type === 'sapper' ? 1.15 : 0.68);
                a.legR.shinPivot.rotation.x = Math.max(0, c) * (a.type === 'scout' || a.type === 'leaper' || a.type === 'sapper' ? 1.15 : 0.68);

                if (a.cfg.hasFrontShield) {
                    // Brace heavy shield forward while advancing!
                    a.armL.rotation.x = -0.92 + s * 0.06;
                    a.armR.rotation.x = a.ranged ? (-0.9 - strikeFwd * 0.5) : (s * 0.55 - strikeFwd * 1.1);
                } else if (a.ranged) {
                    a.armL.rotation.x = a.cfg.isHeavyGunner ? (-0.88 - strikeFwd * 0.4) : (-s * a.strideAmp * 0.6);
                    a.armR.rotation.x = -0.9 - strikeFwd * 0.6;
                } else {
                    a.armL.rotation.x = -s * a.strideAmp * 0.85 - strikeFwd;
                    a.armR.rotation.x = s * a.strideAmp * 0.85 - strikeFwd;
                }

                if (a.tailPivot) a.tailPivot.rotation.y = s * 0.35;

                if (a.type === 'scout' || a.type === 'leaper' || a.type === 'sapper') {
                    a.hipPivot.position.y = 1.08 + Math.abs(s) * 0.22;
                    a.hipPivot.rotation.z = s * 0.08;
                    a.torsoPivot.rotation.x = a.baseLean + Math.abs(c) * 0.09 + flinchBack;
                } else if (a.type === 'brute' || a.type === 'overlord' || a.type === 'dreadnought' || a.type === 'heavy_gunner') {
                    a.hipPivot.position.y = 1.08 - Math.abs(s) * 0.16;
                    a.hipPivot.rotation.z = s * 0.13;
                    a.torsoPivot.rotation.y = -s * 0.11;
                    a.torsoPivot.rotation.x = a.baseLean + flinchBack + strikeFwd * 0.5;

                    const stepSign = s >= 0 ? 1 : -1;
                    if (stepSign !== a.lastStepSign) {
                        a.lastStepSign = stepSign;
                        if (distToPlayer < 34) {
                            const prox = 1 - distToPlayer / 34;
                            this.sound.playGiantStomp(prox);
                            XB.events.emit('camera:shake', { intensity: prox * 0.12 });
                        }
                    }
                } else {
                    a.hipPivot.position.y = 1.08 + Math.abs(s) * 0.08;
                    a.hipPivot.rotation.z = s * 0.035;
                    a.torsoPivot.rotation.x = a.baseLean + flinchBack + strikeFwd * 0.35;
                }
            } else {
                a.legL.legPivot.rotation.x *= 0.85;
                a.legR.legPivot.rotation.x *= 0.85;
                a.hipPivot.rotation.z *= 0.85;
                a.torsoPivot.rotation.x = a.baseLean + flinchBack + strikeFwd * 0.35;
                if (a.ranged) {
                    a.armR.rotation.x = -0.92 - strikeFwd * 0.5;
                    if (a.cfg.isHeavyGunner) a.armL.rotation.x = -0.92 - strikeFwd * 0.5;
                }
            }

            a.headGroup.rotation.y = Math.sin(a.walkPhase * 0.55) * 0.14;
            a.coreGlow.rotation.y += dt * 3.2;
            a.coreGlow.scale.setScalar(0.92 + Math.sin(a.walkPhase * 0.8) * 0.12);
            if (a.backTurbine) a.backTurbine.rotation.z += dt * (a.meleeChargeWindup > 0 ? 18.0 : 7.5);
            if (a.bossOuterRing) a.bossOuterRing.rotation.z -= dt * 2.4;
            if (a.ammoDrum && a.attackWindup > 0) a.ammoDrum.rotation.x += dt * 11.0;
            const mgSpin = (a.burstLeft > 0 || a.attackWindup > 0) ? 30.0 : 3.5;
            if (a.gunBarrelsR) a.gunBarrelsR.rotation.z += dt * mgSpin;
            if (a.gunBarrelsL) a.gunBarrelsL.rotation.z -= dt * mgSpin;
            if (a.sawL) a.sawL.rotation.x += dt * 24.0;
            if (a.sawR) a.sawR.rotation.x += dt * 24.0;
            if (a.bombCore) a.bombCore.scale.setScalar(0.88 + Math.sin(a.walkPhase * 1.8) * 0.24);
            if (a.gravRing) a.gravRing.rotation.z += dt * 4.5;
            if (a.medicHalo) a.medicHalo.rotation.z -= dt * 3.2;
            if (a.shieldAuraRing) a.shieldAuraRing.rotation.z += dt * 1.8;
        }

        _ensureCollisionGrid() {
            const boxes = this.map.boxes;
            if (this._colGridMap === this.map && this._colGridCount === boxes.length) return;
            this._colGridMap = this.map;
            this._colGridCount = boxes.length;
            this._colHalf = 112;
            this._colCell = 16;
            this._colDim = 14;
            this._colStamp = this._colStamp || 0;
            const total = this._colDim * this._colDim;
            const grid = new Array(total);
            for (let k = 0; k < total; k++) grid[k] = [];
            const half = this._colHalf;
            const cell = this._colCell;
            const maxIdx = this._colDim - 1;

            for (let i = 0; i < boxes.length; i++) {
                const b = boxes[i];
                if (b.playerOnly || b.isShieldScreen) continue;
                const x0 = Math.max(0, Math.min(maxIdx, Math.floor((b.minX + half) / cell)));
                const x1 = Math.max(0, Math.min(maxIdx, Math.floor((b.maxX + half) / cell)));
                const z0 = Math.max(0, Math.min(maxIdx, Math.floor((b.minZ + half) / cell)));
                const z1 = Math.max(0, Math.min(maxIdx, Math.floor((b.maxZ + half) / cell)));
                for (let gz = z0; gz <= z1; gz++) {
                    const row = gz * this._colDim;
                    for (let gx = x0; gx <= x1; gx++) {
                        grid[row + gx].push(b);
                    }
                }
            }
            this._colGrid = grid;
        }

        _resolveBoxPush(pos, radius, enemyHeight, b) {
            if (b.playerOnly || b.isShieldScreen) return;
            if (pos.y >= b.maxY - 0.12 || pos.y + enemyHeight <= b.minY + 0.12) return;
            if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX ||
                pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) return;

            const closestX = pos.x < b.minX ? b.minX : (pos.x > b.maxX ? b.maxX : pos.x);
            const closestZ = pos.z < b.minZ ? b.minZ : (pos.z > b.maxZ ? b.maxZ : pos.z);
            const dx = pos.x - closestX;
            const dz = pos.z - closestZ;
            const distSq = dx * dx + dz * dz;
            if (distSq < radius * radius) {
                if (distSq > 0.00001) {
                    const dist = Math.sqrt(distSq);
                    const push = radius - dist;
                    pos.x += (dx / dist) * push;
                    pos.z += (dz / dist) * push;
                } else {
                    const pushL = Math.abs(pos.x - b.minX);
                    const pushR = Math.abs(b.maxX - pos.x);
                    const pushB = Math.abs(pos.z - b.minZ);
                    const pushF = Math.abs(b.maxZ - pos.z);
                    const m = Math.min(pushL, pushR, pushB, pushF);
                    if (m === pushL) pos.x = b.minX - radius;
                    else if (m === pushR) pos.x = b.maxX + radius;
                    else if (m === pushB) pos.z = b.minZ - radius;
                    else pos.z = b.maxZ + radius;
                }
            }
        }

        _resolveAlienCollisions(pos, radius, enemyHeight = 2.4) {
            this._ensureCollisionGrid();
            const half = this._colHalf;
            const cell = this._colCell;
            const dim = this._colDim;
            const maxIdx = dim - 1;
            const grid = this._colGrid;
            const dynBoxes = this.map.dynamicBoxes;
            const pad = radius + 0.25;
            const limitX = this.map.ARENA_LIMIT_X - radius * 0.5;
            const limitZ = this.map.ARENA_LIMIT_Z - radius * 0.5;

            // Two iterative passes guarantee robots never squeeze through corner intersections!
            for (let pass = 0; pass < 2; pass++) {
                if (pos.x < -limitX) pos.x = -limitX;
                else if (pos.x > limitX) pos.x = limitX;
                if (pos.z < -limitZ) pos.z = -limitZ;
                else if (pos.z > limitZ) pos.z = limitZ;

                const stamp = ++this._colStamp;
                const x0 = Math.max(0, Math.min(maxIdx, Math.floor((pos.x - pad + half) / cell)));
                const x1 = Math.max(0, Math.min(maxIdx, Math.floor((pos.x + pad + half) / cell)));
                const z0 = Math.max(0, Math.min(maxIdx, Math.floor((pos.z - pad + half) / cell)));
                const z1 = Math.max(0, Math.min(maxIdx, Math.floor((pos.z + pad + half) / cell)));

                for (let gz = z0; gz <= z1; gz++) {
                    const row = gz * dim;
                    for (let gx = x0; gx <= x1; gx++) {
                        const bucket = grid[row + gx];
                        for (let i = 0; i < bucket.length; i++) {
                            const b = bucket[i];
                            if (b._visitStamp === stamp) continue;
                            b._visitStamp = stamp;
                            this._resolveBoxPush(pos, radius, enemyHeight, b);
                        }
                    }
                }

                if (typeof this.map.forEachDynamicBoxAround === 'function') {
                    this.map.forEachDynamicBoxAround(pos.x, pos.z, pad, b => {
                        this._resolveBoxPush(pos, radius, enemyHeight, b);
                    });
                } else {
                    for (let i = 0; i < dynBoxes.length; i++) {
                        this._resolveBoxPush(pos, radius, enemyHeight, dynBoxes[i]);
                    }
                }
            }
        }

        _acquireBulletMesh(radius, color, poolKey) {
            if (!this._bulletPools) this._bulletPools = new Map();
            let pool = this._bulletPools.get(poolKey);
            if (pool && pool.length > 0) {
                const mesh = pool.pop();
                mesh.visible = true;
                return mesh;
            }
            const projGeo = this._getGeo('proj_' + radius, () => new THREE.SphereGeometry(radius, 8, 8));
            const projMat = this._getMat('projMat_' + color, () => new THREE.MeshBasicMaterial({ color }));
            const mesh = new THREE.Mesh(projGeo, projMat);
            this.scene.add(mesh);
            return mesh;
        }

        _fireEnemyProjectile(alien, playerPos, playerVel, kind) {
            alien._noShotTime = 0;
            const p = alien.group.position;
            const origin = this._vOrigin.set(p.x, p.y + 1.85 * alien.baseScale, p.z);
            const turretMult = alien.cfg.turretDmgMult || 1.35;

            if (kind === 'grenade') {
                // Parabolic arcing mortar grenade with floor landing ring!
                const targetX = playerPos.x + playerVel.x * 0.45;
                const targetZ = playerPos.z + playerVel.z * 0.45;
                const flightTime = 1.35;
                const grav = 18.0;
                const vx = (targetX - origin.x) / flightTime;
                const vz = (targetZ - origin.z) / flightTime;
                const vy = ((playerPos.y - origin.y) + 0.5 * grav * flightTime * flightTime) / flightTime;

                let rec = this._freeGrenades && this._freeGrenades.length > 0 ? this._freeGrenades.pop() : null;
                if (!rec) {
                    const mesh = new THREE.Mesh(
                        this._getGeo('grenadeGeo', () => new THREE.OctahedronGeometry(0.32, 1)),
                        this._getMat('grenadeMat', () => new THREE.MeshBasicMaterial({ color: 0xf97316 }))
                    );
                    this.scene.add(mesh);
                    const ringMesh = new THREE.Mesh(
                        this._getGeo('grenadeRingGeo', () => new THREE.RingGeometry(2.8, 3.2, 24)),
                        this._getMat('grenadeRingMat', () => new THREE.MeshBasicMaterial({ color: 0xf97316, side: THREE.DoubleSide, transparent: true, opacity: 0.7 }))
                    );
                    ringMesh.rotation.x = Math.PI / 2;
                    this.scene.add(ringMesh);
                    rec = { mesh, ringMesh, vel: new THREE.Vector3() };
                }
                rec.mesh.visible = true;
                rec.mesh.position.copy(origin);
                rec.ringMesh.visible = true;
                rec.ringMesh.position.set(targetX, 0.12, targetZ);
                rec.ringMesh.scale.set(1, 1, 1);
                rec.vel.set(vx, vy, vz);
                rec.gravity = grav;
                rec.isGrenade = true;
                rec.blastRadius = 4.4;
                rec.damage = alien.damage;
                rec.turretMult = turretMult;
                rec.life = 2.5;
                rec.color = 0xf97316;
                rec.reflected = false;
                this.enemyBullets.push(rec);
                return;
            }

            const isMG = (kind === 'mg');
            const isRail = (kind === 'rail');
            const isSniper = (kind === 'sniper');
            const isPyro = (kind === 'pyro');
            const isCryo = (kind === 'cryo');
            const isEmp = (kind === 'emp');
            const isGravity = (kind === 'gravity');
            const isRocket = (kind === 'rocket');
            const isAcid = (kind === 'acid');
            const isLaser = (kind === 'laser');

            const speed = isRail ? 64
                : (isSniper || isLaser ? 52
                    : (isMG ? 39
                        : (isEmp ? 36
                            : (isCryo || isAcid ? 29
                                : (isGravity || isRocket ? 27
                                    : (isPyro ? 27 : (alien.cfg.isBoss ? 27 : 22)))))));
            const dist = origin.distanceTo(playerPos);
            const leadTime = (isRail || isSniper || isLaser) ? 0.12 : (isMG ? Math.min(0.32, (dist / speed) * 0.45) : Math.min(0.65, (dist / speed) * 0.55));
            const aimTarget = this._vTarget.set(
                playerPos.x + playerVel.x * leadTime,
                playerPos.y + 1.35,
                playerPos.z + playerVel.z * leadTime
            );
            const baseDir = aimTarget.sub(origin).normalize();

            const volleyCount = (alien.cfg.isBoss && !isMG) ? 3 : (isRocket ? 2 : 1);
            const color = isRail ? 0x38bdf8
                : (isSniper ? 0xf43f5e
                    : (isLaser ? 0xfef08a
                        : (isEmp ? 0x22d3ee
                            : (isGravity ? 0x38bdf8
                                : (isRocket ? 0xfb923c
                                    : (isAcid ? 0x84cc16
                                        : (isPyro ? 0xf97316
                                            : (isCryo ? 0x67e8f9
                                                : (isMG ? (alien.type === 'aegis_commander' ? 0x34d399 : 0xfbbf24)
                                                    : (alien.cfg.isBoss ? 0xfacc15 : 0x4ade80))))))))));
            const radius = isMG ? 0.16 : (isRail || isLaser ? 0.22 : (isSniper || isRocket ? 0.26 : (isPyro || isCryo || isAcid || isEmp || isGravity ? 0.25 : (alien.cfg.isBoss ? 0.42 : 0.22))));
            const poolKey = `${radius}_${color}`;

            for (let v = 0; v < volleyCount; v++) {
                const dir = this._vBulletDir.copy(baseDir);
                if (volleyCount > 1) {
                    const spread = (v - (volleyCount - 1) / 2) * (isRocket ? 0.08 : 0.12);
                    dir.applyAxisAngle(this._yAxis, spread);
                } else if (isMG || isPyro || isAcid) {
                    const jitter = (Math.random() - 0.5) * (isPyro ? 0.08 : 0.055);
                    dir.applyAxisAngle(this._yAxis, jitter);
                    dir.y += (Math.random() - 0.5) * 0.03;
                    dir.normalize();
                }

                const mesh = this._acquireBulletMesh(radius, color, poolKey);
                mesh.position.copy(origin);

                let rec = this._freeBulletRecs.length > 0 ? this._freeBulletRecs.pop() : null;
                if (!rec) {
                    rec = { _pooledRec: true, vel: new THREE.Vector3() };
                }
                rec.mesh = mesh;
                rec._pooledMesh = true;
                rec._poolKey = poolKey;
                rec.vel.copy(dir).multiplyScalar(speed);
                rec.gravity = 0;
                rec.isGrenade = false;
                rec.isPyro = isPyro;
                rec.isAcid = isAcid;
                rec.isRocket = isRocket;
                rec.empSlowTurret = isEmp ? 2.2 : 0;
                rec.empDrain = isEmp ? 5 : 0;
                rec.gravityPull = isGravity ? 10.5 : 0;
                rec.cryoSlow = isCryo ? 1.35 : 0;
                rec.turretMult = turretMult;
                rec.damage = isRocket ? Math.round(alien.damage * 0.65) : alien.damage;
                rec.life = isMG || isLaser ? 3.2 : 4.5;
                rec.color = color;
                rec.reflected = false;
                this.enemyBullets.push(rec);
            }
        }
    }

    XB.EnemySystem = EnemySystem;
})(window);
