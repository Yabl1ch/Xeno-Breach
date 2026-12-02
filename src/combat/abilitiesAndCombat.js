/**
 * Combat, 11 Weapons Execution (including Polymer Beam "ГЕЛИОС-П", Cryo-Launcher, Hydra Homing Rockets),
 * Weapon Attachments Stat Engine, 8 Polymer Glove Abilities (with 3 sub-upgrade tracks),
 * Shield-Break Polymer Wave Nova on Apex Armor, Shootable 3D Wave Trigger Buttons, and Magnetic Loot.
 */
(function (global) {
    'use strict';

    const XB = (global.XB = global.XB || {});

    class CombatSystem {
        constructor(scene, camera, mapBuilder, enemySystem, viewModel, soundEngine) {
            this.scene = scene;
            this.camera = camera;
            this.map = mapBuilder;
            this.enemies = enemySystem;
            this.vm = viewModel;
            this.sound = soundEngine;

            this.raycaster = new THREE.Raycaster();

            // Dynamic projectiles & FX
            this.playerOrbs = [];
            this.flamePuffs = [];
            this.firePools = [];
            this.vortexTraps = [];
            this.shockwaves = [];
            this.tracers = [];
            this.particles = [];
            this.pickups = [];

            // Polymer Glove Loadout (6 Active Slots out of 12 total abilities, with Orbital Strike ready on [Y]!)
            const orbIdx = XB.GLOVE_POWERS.findIndex(p => p.id === 'orbital_strike');
            const starterLast = orbIdx !== -1 ? orbIdx : 5;
            this.unlockedPowers = new Set([0, 1, 2, 3, 4, 5, starterLast]);
            this.equippedGloveSlots = [0, 1, 2, 3, 4, starterLast]; // [Q, E, F/R, T, V, Y]
            this.activeSlotIndex = 0;

            this.polymerEnergy = 100;
            this.baseMaxPolymerEnergy = 100;
            this.maxPolymerEnergy = 100;
            this.currentArmor = null;
            this.gloveCooldowns = XB.GLOVE_POWERS.map(() => 0);
            this.gloveUpgrades = XB.GLOVE_POWERS.map(() => ({ power: 1, area: 1, efficiency: 1 }));

            // Active Buffs & Protection
            this.aegisShieldTimer = 0;
            this.polymerFireBuffTimer = 0;
            this.overdriveTimer = 0;
            this.timeSlowTimer = 0;
            this.timeStopTimer = 0;
            this.shieldBreakNovaCooldown = 0;
            this.emergencyInvulnTimer = 0;

            this.shotCounter = 0;

            this.shieldDomeMesh = null;
            this._buildShieldDome();

            this._particleGeo = new THREE.BoxGeometry(0.15, 0.15, 0.15);
            this._unitTracerGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
            this._unitTracerGeo.rotateX(Math.PI / 2);
            this._shockGeo = new THREE.SphereGeometry(1, 12, 10);

            this._coinGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.09, 14);
            this._coinGeo.rotateX(Math.PI / 2);
            this._coinMat = new THREE.MeshStandardMaterial({
                color: 0xfacc15,
                metalness: 0.72,
                roughness: 0.25,
                emissive: 0xca8a04,
                emissiveIntensity: 0.45
            });
            this._coinInnerGeo = new THREE.BoxGeometry(0.24, 0.24, 0.12);
            this._coinInnerMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });

            this._crystalGeo = new THREE.OctahedronGeometry(0.42, 0);
            this._crystalHaloGeo = new THREE.OctahedronGeometry(0.54, 0);
            this._crystalHaloMat = new THREE.MeshBasicMaterial({ color: 0x6ee7b7, wireframe: true, transparent: true, opacity: 0.38 });
            this._crystalMats = new Map();
            this._supplyGeos = new Map();
            this._supplyMats = new Map();

            this._freeParticles = [];
            this._freeTracers = [];
            this._freeShockwaves = [];
            this._freeFlames = [];
            this._flameGeo = new THREE.DodecahedronGeometry(0.25, 0);
            this._maxParticles = 84;
            this._maxTracers = 48;
            this._maxShockwaves = 16;
            this._maxFlames = 40;
            this._vMid = new THREE.Vector3();
            this._vDiff = new THREE.Vector3();
            this._vRayScreen = new THREE.Vector2();
            this._vRayEnd = new THREE.Vector3();
            this._vTmpDir = new THREE.Vector3();
            this._vTmpPos = new THREE.Vector3();
            this._vTmpBounce = new THREE.Vector3();
        }

        _buildShieldDome() {
            const dome = new THREE.Mesh(
                new THREE.IcosahedronGeometry(2.15, 1),
                new THREE.MeshBasicMaterial({
                    color: 0x34d399,
                    wireframe: true,
                    transparent: true,
                    opacity: 0.38
                })
            );
            dome.visible = false;
            this.scene.add(dome);
            this.shieldDomeMesh = dome;
        }

        reset() {
            this.playerOrbs.forEach(o => this.scene.remove(o.mesh));
            this.playerOrbs = [];
            this.flamePuffs.forEach(f => { f.mesh.visible = false; f.hitSet.clear(); this._freeFlames.push(f); });
            this.flamePuffs = [];
            this.firePools.forEach(p => this.scene.remove(p.mesh));
            this.firePools = [];
            this.vortexTraps.forEach(v => this.scene.remove(v.mesh));
            this.vortexTraps = [];
            this.shockwaves.forEach(s => { s.mesh.visible = false; this._freeShockwaves.push(s); });
            this.shockwaves = [];
            this.tracers.forEach(t => { t.mesh.visible = false; this._freeTracers.push(t); });
            this.tracers = [];
            this.particles.forEach(p => { p.mesh.visible = false; this._freeParticles.push(p); });
            this.particles = [];
            this.pickups.forEach(pk => this.scene.remove(pk.mesh));
            this.pickups = [];

            const orbIdx = XB.GLOVE_POWERS.findIndex(p => p.id === 'orbital_strike');
            const starterLast = orbIdx !== -1 ? orbIdx : 5;
            this.unlockedPowers = new Set([0, 1, 2, 3, 4, 5, starterLast]);
            this.equippedGloveSlots = [0, 1, 2, 3, 4, starterLast];
            this.activeSlotIndex = 0;

            this.baseMaxPolymerEnergy = 100;
            this.maxPolymerEnergy = 100;
            this.polymerEnergy = 100;
            this.currentArmor = null;
            this.gloveCooldowns = XB.GLOVE_POWERS.map(() => 0);
            this.gloveUpgrades = XB.GLOVE_POWERS.map(() => ({ power: 1, area: 1, efficiency: 1 }));

            this.aegisShieldTimer = 0;
            this.polymerFireBuffTimer = 0;
            this.overdriveTimer = 0;
            this.timeSlowTimer = 0;
            this.timeStopTimer = 0;
            this.shieldBreakNovaCooldown = 0;
            this.emergencyInvulnTimer = 0;
            this.shotCounter = 0;
            if (this.shieldDomeMesh) this.shieldDomeMesh.visible = false;
        }

        syncArmorState(armor, reactorLvl = 0) {
            this.currentArmor = armor || null;
            const suitPolyBonus = (armor && armor.polymerStorageBonus) ? armor.polymerStorageBonus : 0;
            this.maxPolymerEnergy = this.baseMaxPolymerEnergy + suitPolyBonus + (reactorLvl || 0) * 20;
            this.polymerEnergy = Math.min(this.maxPolymerEnergy, this.polymerEnergy);
        }

        /**
         * Computes effective weapon stats factoring Level, Attachments, and Exosuit Armor Perks.
         */
        getWeaponStats(weaponIdx, weaponLvl, equippedAttMap, armor = this.currentArmor) {
            const base = XB.WEAPONS[weaponIdx];
            const lvlOffset = Math.max(0, weaponLvl - 1);
            let dmgMult = 1 + lvlOffset * 0.11 + Math.max(0, weaponLvl - 8) * 0.03;
            let ammoMult = (1 + lvlOffset * 0.06) * (armor && armor.ammoMult ? armor.ammoMult : 1.0);
            let spreadMult = 1.0;
            let recoilMult = 1.0;
            let reloadMult = Math.max(0.76, 1 - lvlOffset * 0.012) * (armor && armor.reloadMult ? armor.reloadMult : 1.0);
            let rateMult = Math.max(0.76, 1 - lvlOffset * 0.012) * (armor && armor.fireRateMult ? armor.fireRateMult : 1.0);
            let critMult = 1.75 + (base.critBonus || 0) + lvlOffset * 0.02 + (armor && armor.critBonus ? armor.critBonus : 0);
            let polyBurst = false;
            let cryoHit = 0;
            let shockHit = 0;
            let polyRestore = 0;

            if (equippedAttMap) {
                for (const slot of ['barrel', 'mag', 'optic', 'core']) {
                    const attId = equippedAttMap[slot];
                    if (!attId) continue;
                    const list = XB.ATTACHMENTS[slot] || [];
                    const att = list.find(x => x.id === attId);
                    if (!att) continue;
                    if (att.dmgMult) dmgMult *= att.dmgMult;
                    if (att.ammoMult) ammoMult *= att.ammoMult;
                    if (att.spreadMult) spreadMult *= att.spreadMult;
                    if (att.recoilMult) recoilMult *= att.recoilMult;
                    if (att.reloadMult) reloadMult *= att.reloadMult;
                    if (att.rateMult) rateMult *= att.rateMult;
                    if (att.critBonus) critMult += att.critBonus;
                    if (att.polyBurst) polyBurst = true;
                    if (att.cryoHit) cryoHit = Math.max(cryoHit, att.cryoHit);
                    if (att.shockHit) shockHit = Math.max(shockHit, att.shockHit);
                    if (att.polyRestore) polyRestore += att.polyRestore;
                }
            }

            if (this.overdriveTimer > 0) {
                dmgMult *= 1.24;
                rateMult *= 0.78;
            }

            const minReloadFloor = base.usesPolymer ? 0.35 : 0.55;
            return {
                damage: Math.round(base.damage * dmgMult),
                maxAmmo: base.usesPolymer ? Math.round(this.maxPolymerEnergy) : Math.max(1, Math.round(base.maxAmmo * ammoMult)),
                spread: base.spread * spreadMult,
                recoilMult,
                reloadTime: Math.max(minReloadFloor, base.reloadTime * reloadMult),
                fireRate: Math.max(0.032, base.fireRate * rateMult),
                critMult,
                polyBurst,
                cryoHit,
                shockHit,
                polyRestore
            };
        }

        // =====================================================================
        // ATOMIC HEART POLYMER GLOVE: 5 ACTIVE SLOTS / 8 TOTAL ABILITIES
        // =====================================================================
        castGloveSlot(slotIdx, gameCtx) {
            const powerIdx = this.equippedGloveSlots[slotIdx];
            if (powerIdx === undefined) return false;
            return this.castGlovePower(powerIdx, slotIdx, gameCtx);
        }

        castGlovePower(powerIdx, slotIdx, gameCtx) {
            const power = XB.GLOVE_POWERS[powerIdx];
            if (!power) return false;

            const upg = this.gloveUpgrades[powerIdx];
            const effMult = Math.max(0.58, 1 - (upg.efficiency - 1) * 0.08);
            const areaMult = 1 + (upg.area - 1) * 0.14;
            const powMult = 1 + (upg.power - 1) * 0.22;

            const cdLeft = this.gloveCooldowns[powerIdx];
            if (cdLeft > 0) {
                gameCtx.showToast(`${power.shortName}: КД ${cdLeft.toFixed(1)}с`, '#94a3b8');
                return false;
            }
            const energyCost = Math.max(8, Math.round(power.energyCost * effMult));
            if (this.polymerEnergy < energyCost) {
                gameCtx.showToast(`НУЖНО ${energyCost} ПОЛИМЕРА!`, '#f59e0b');
                return false;
            }

            const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
            const pPos = gameCtx.playerPos;

            if (power.id === 'orbital_strike') {
                if (gameCtx && typeof gameCtx.openOrbitalCartridge === 'function' && !gameCtx.targetPos) {
                    if (slotIdx >= 0) this.activeSlotIndex = slotIdx;
                    gameCtx.openOrbitalCartridge(powerIdx, slotIdx);
                    return true;
                }
                const tx = gameCtx.targetPos ? gameCtx.targetPos.x : Math.max(-this.map.ARENA_LIMIT_X + 3, Math.min(this.map.ARENA_LIMIT_X - 3, pPos.x + forward.x * 24));
                const tz = gameCtx.targetPos ? gameCtx.targetPos.z : Math.max(-this.map.ARENA_LIMIT_Z + 3, Math.min(this.map.ARENA_LIMIT_Z - 3, pPos.z + forward.z * 24));
                return this.triggerOrbitalStrikeAt(tx, tz, powerIdx, slotIdx, gameCtx);
            }

            if (slotIdx >= 0) this.activeSlotIndex = slotIdx;
            this.polymerEnergy -= energyCost;

            const armorCdMult = gameCtx.armor ? gameCtx.armor.gloveCdMult : 1.0;
            this.gloveCooldowns[powerIdx] = power.cooldown * armorCdMult * effMult;

            this.vm.triggerGloveCast(power.id, power.hex);
            this.sound.playGloveCast(power.id);

            const origin = this.vm.getGloveWorldPos();

            if (power.id === 'shield') {
                const dur = power.duration * areaMult;
                this.aegisShieldTimer = dur;
                const shieldRestore = Math.round(power.power * powMult);
                gameCtx.restoreShield(shieldRestore);

                for (const a of this.enemies.aliens) {
                    if (a.dying) continue;
                    const d = a.group.position.distanceTo(pPos);
                    if (d < power.radius * areaMult) {
                        const push = a.group.position.clone().sub(pPos).setY(0).normalize();
                        a.knockVel.addScaledVector(push, 16);
                        a.shockTimer = Math.max(a.shockTimer, 1.8);
                    }
                }
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.4, 0)), power.radius * areaMult, power.hex, 0.36);
                gameCtx.showToast(`ЭНЕРГОЩИТ «ЭГИДА» (${dur.toFixed(1)}с)`, power.color);
            } else if (power.id === 'freeze') {
                const freezeDur = power.duration * areaMult;
                const range = power.radius * areaMult;
                let frozenCount = 0;

                this._spawnTracer(origin, origin.clone().addScaledVector(forward, range * 0.72), power.hex, 0.36);
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.2, 0)), 10.5 * areaMult, power.hex, 0.38);

                for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                    const a = this.enemies.aliens[i];
                    if (a.dying) continue;
                    const toA = a.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)).sub(pPos.clone().add(new THREE.Vector3(0, 1.4, 0)));
                    const dist = toA.length();
                    const dir = toA.clone().normalize();
                    if ((dist < range && dir.dot(forward) > 0.6) || dist < 10.5 * areaMult) {
                        a.freezeTimer = Math.max(a.freezeTimer, a.cfg.isBoss ? freezeDur * 0.5 : freezeDur);
                        a.burnTimer = 0;
                        frozenCount++;
                        this._spawnParticles(a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0)), power.hex, 10, 6);
                        this.damageAlien(a, power.power * powMult, a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0)), power.hex, false, 1.75, gameCtx);
                    }
                }
                gameCtx.showToast(`КРИО-ПОТОК: ЗАМОРОЖЕНО ${frozenCount}`, power.color);
            } else if (power.id === 'fire') {
                const buffDur = power.duration * areaMult;
                this.polymerFireBuffTimer = buffDur;
                const blastRange = power.radius * areaMult;

                this._spawnTracer(origin, origin.clone().addScaledVector(forward, 18), power.hex, 0.42);
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.2, 0)), 10.5 * areaMult, power.hex, 0.35);

                for (let k = 1; k <= 3; k++) {
                    const poolPos = pPos.clone().addScaledVector(new THREE.Vector3(forward.x, 0, forward.z).normalize(), k * 5.2);
                    poolPos.x = Math.max(-this.map.ARENA_LIMIT_X + 2, Math.min(this.map.ARENA_LIMIT_X - 2, poolPos.x));
                    poolPos.z = Math.max(-this.map.ARENA_LIMIT_Z + 2, Math.min(this.map.ARENA_LIMIT_Z - 2, poolPos.z));
                    const floorY = this.map.getFloorHeightAt(poolPos.x, poolPos.z, pPos.y + 1.0);
                    const poolMesh = new THREE.Mesh(
                        new THREE.CylinderGeometry(3.4 * areaMult, 3.6 * areaMult, 0.14, 16),
                        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.62 })
                    );
                    poolMesh.position.set(poolPos.x, floorY + 0.08, poolPos.z);
                    this.scene.add(poolMesh);
                    this.firePools.push({ mesh: poolMesh, radius: 3.6 * areaMult, life: 6.5 * areaMult, maxLife: 6.5 * areaMult, tick: 0, dmg: 20 * powMult });
                }

                for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                    const a = this.enemies.aliens[i];
                    if (a.dying) continue;
                    const toA = a.group.position.clone().sub(pPos);
                    const dist = toA.length();
                    if ((dist < blastRange && toA.normalize().dot(forward) > 0.56) || dist < 10.0) {
                        a.polymerCoatTimer = 6.5 * areaMult;
                        a.burnTimer = Math.max(a.burnTimer, 5.2 * areaMult);
                        a.freezeTimer = 0;
                        this.damageAlien(a, power.power * powMult, a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0)), power.hex, false, 1.75, gameCtx);
                    }
                }
                gameCtx.showToast(`ПОЛИМЕРНЫЙ ОГОНЬ (${buffDur.toFixed(1)}с) • +40% УРОН`, power.color);
            } else if (power.id === 'timeslow') {
                const dur = power.duration * areaMult;
                this.timeSlowTimer = Math.max(this.timeSlowTimer, dur);
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.5, 0)), 38, power.hex, 0.45);
                gameCtx.showToast(`ХРОНО-СДВИГ: ЗАМЕДЛЕНИЕ 0.22x (${dur.toFixed(1)}с)`, power.color);
            } else if (power.id === 'knockback') {
                const range = power.radius * areaMult;
                const force = 28 * powMult;
                let hitCount = 0;

                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.4, 0)), range * 0.75, power.hex, 0.34);
                this._spawnTracer(origin, origin.clone().addScaledVector(forward, range * 0.8), power.hex, 0.45);

                for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                    const a = this.enemies.aliens[i];
                    if (a.dying) continue;
                    const toA = a.group.position.clone().sub(pPos);
                    const dist = toA.length();
                    const dir = dist > 0.01 ? toA.clone().setY(0).normalize() : forward.clone().setY(0).normalize();
                    const inCone = dist < range && dir.dot(new THREE.Vector3(forward.x, 0, forward.z).normalize()) > 0.35;
                    if (inCone || dist < 11.5 * areaMult) {
                        a.knockVel.addScaledVector(dir, a.cfg.isBoss ? force * 0.45 : force);
                        a.shockTimer = Math.max(a.shockTimer, 2.2);
                        hitCount++;
                        this.damageAlien(a, power.power * powMult, a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0)), power.hex, false, 1.75, gameCtx);
                    }
                }
                // Also blow away incoming enemy projectiles!
                for (let b = this.enemies.enemyBullets.length - 1; b >= 0; b--) {
                    const bul = this.enemies.enemyBullets[b];
                    if (bul.mesh.position.distanceTo(pPos) < range) {
                        bul.vel.negate().multiplyScalar(1.8);
                        bul.reflected = true;
                    }
                }
                gameCtx.showToast(`УДАРНЫЙ ИМПУЛЬС: ОТКИНУТО ${hitCount}`, power.color);
            } else if (power.id === 'timestop') {
                const dur = power.duration * areaMult;
                this.timeStopTimer = Math.max(this.timeStopTimer, dur);
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.5, 0)), 44, power.hex, 0.55);
                gameCtx.showToast(`ХРОНО-СТАЗИС: ПОЛНЫЙ СТОП (${dur.toFixed(1)}с)`, power.color);
            } else if (power.id === 'telekinesis') {
                let lifted = 0;
                const radius = power.radius * areaMult;
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.4, 0)), radius, power.hex, 0.42);
                for (const a of this.enemies.aliens) {
                    if (a.dying) continue;
                    if (a.group.position.distanceTo(pPos) <= radius && lifted < 14) {
                        a.telekinesisTimer = power.duration;
                        a.telekinesisSlammed = false;
                        lifted++;
                        this._spawnTracer(origin, a.group.position.clone().add(new THREE.Vector3(0, 1.6, 0)), power.hex, 0.055);
                    }
                }
                gameCtx.showToast(`МАСС-ТЕЛЕКИНЕЗ: ПОДНЯТО ${lifted}`, power.color);
            } else if (power.id === 'shock_siphon') {
                const radius = power.radius * areaMult;
                let drained = 0;
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.4, 0)), radius, power.hex, 0.36);
                for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                    const a = this.enemies.aliens[i];
                    if (a.dying) continue;
                    if (a.group.position.distanceTo(pPos) <= radius) {
                        a.shockTimer = Math.max(a.shockTimer, power.duration * areaMult);
                        const aCenter = a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0));
                        this._spawnTracer(origin, aCenter, power.hex, 0.065);
                        this.damageAlien(a, power.power * powMult, aCenter, power.hex, false, 1.75, gameCtx);
                        drained++;
                    }
                }
                if (drained > 0) {
                    const healAmt = Math.min(140, drained * Math.round(14 * powMult));
                    gameCtx.restoreHpAndShield(healAmt, Math.round(healAmt * 0.7));
                }
                gameCtx.showToast(`ЭМИ-СИФОН: ЦЕЛЕЙ ${drained}`, power.color);
            } else if (power.id === 'polymer_turret') {
                const flatFwd = new THREE.Vector3(forward.x, 0, forward.z).normalize();
                const tx = Math.max(-this.map.ARENA_LIMIT_X + 3, Math.min(this.map.ARENA_LIMIT_X - 3, pPos.x + flatFwd.x * 3.8));
                const tz = Math.max(-this.map.ARENA_LIMIT_Z + 3, Math.min(this.map.ARENA_LIMIT_Z - 3, pPos.z + flatFwd.z * 3.8));
                const ty = this.map.getFloorHeightAt(tx, tz, pPos.y + 1.5);
                this._spawnShockwave(new THREE.Vector3(tx, ty + 0.8, tz), 3.2, power.hex, 0.28);
                this._spawnTracer(origin, new THREE.Vector3(tx, ty + 1.1, tz), power.hex, 0.08);
                if (gameCtx.building) {
                    gameCtx.building.spawnTurret('polymer', tx, ty, tz, power.duration * areaMult, gameCtx, {
                        damage: Math.round(power.power * powMult),
                        fireRate: Math.max(0.13, 0.26 / Math.sqrt(powMult)),
                        range: power.radius * areaMult
                    });
                }
                gameCtx.showToast(`ПОЛИМЕР-ТУРЕЛЬ РАЗВЁРНУТА (${Math.round(power.duration * areaMult)}с)`, power.color);
            } else if (power.id === 'orbital_strike') {
                const tx = Math.max(-this.map.ARENA_LIMIT_X + 3, Math.min(this.map.ARENA_LIMIT_X - 3, pPos.x + forward.x * 24));
                const tz = Math.max(-this.map.ARENA_LIMIT_Z + 3, Math.min(this.map.ARENA_LIMIT_Z - 3, pPos.z + forward.z * 24));
                this._executeOrbitalStrikeFx(tx, tz, power, powMult, areaMult, gameCtx);
            } else if (power.id === 'vortex_trap') {
                this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
                const flatFwd = new THREE.Vector3(forward.x, 0, forward.z).normalize();
                const trapPos = pPos.clone().addScaledVector(flatFwd, 14);
                const hits = this.raycaster.intersectObjects(this._collectTargetMeshes(false), true);
                if (hits.length > 0 && hits[0].distance < 50) trapPos.copy(hits[0].point);
                trapPos.x = Math.max(-this.map.ARENA_LIMIT_X + 3, Math.min(this.map.ARENA_LIMIT_X - 3, trapPos.x));
                trapPos.z = Math.max(-this.map.ARENA_LIMIT_Z + 3, Math.min(this.map.ARENA_LIMIT_Z - 3, trapPos.z));
                const floorY = this.map.getFloorHeightAt(trapPos.x, trapPos.z, pPos.y + 1.5);
                const vMesh = new THREE.Group();
                vMesh.position.set(trapPos.x, floorY + 1.2, trapPos.z);
                vMesh.add(
                    new THREE.Mesh(new THREE.OctahedronGeometry(0.65, 1), new THREE.MeshBasicMaterial({ color: 0x0f172a })),
                    new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.14, 8, 24), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }))
                );
                vMesh.children[1].rotation.x = Math.PI / 2;
                this.scene.add(vMesh);
                this.vortexTraps.push({
                    mesh: vMesh,
                    radius: power.radius * areaMult,
                    life: power.duration * areaMult,
                    dmg: power.power * powMult,
                    tick: 0
                });
                gameCtx.showToast(`ГРАВИ-ВОРОНКА УСТАНОВЛЕНА (${(power.duration * areaMult).toFixed(1)}с)`, power.color);
            } else if (power.id === 'nano_overdrive') {
                const dur = power.duration * areaMult;
                this.overdriveTimer = Math.max(this.overdriveTimer, dur);
                const heal = Math.round(power.power * powMult);
                gameCtx.restoreHpAndShield(heal, Math.round(heal * 0.9));
                this._spawnShockwave(pPos.clone().add(new THREE.Vector3(0, 1.3, 0)), 11, power.hex, 0.36);
                gameCtx.showToast(`НАНО-БЕРСЕРК (${dur.toFixed(1)}с): +35% УРОН И +50% ТЕМП!`, power.color);
            }

            XB.events.emit('hud:sync');
            return true;
        }

        triggerOrbitalStrikeAt(tx, tz, powerIdx, slotIdx, gameCtx) {
            const pIdx = (powerIdx !== null && powerIdx !== undefined)
                ? powerIdx
                : XB.GLOVE_POWERS.findIndex(p => p.id === 'orbital_strike');
            const power = XB.GLOVE_POWERS[pIdx];
            if (!power) return false;

            const upg = this.gloveUpgrades[pIdx] || { power: 1, area: 1, efficiency: 1 };
            const effMult = Math.max(0.58, 1 - (upg.efficiency - 1) * 0.08);
            const areaMult = 1 + (upg.area - 1) * 0.14;
            const powMult = 1 + (upg.power - 1) * 0.22;

            const cdLeft = this.gloveCooldowns[pIdx] || 0;
            if (cdLeft > 0) {
                gameCtx.showToast(`${power.shortName}: КД ${cdLeft.toFixed(1)}с`, '#94a3b8');
                return false;
            }
            const energyCost = Math.max(8, Math.round(power.energyCost * effMult));
            if (this.polymerEnergy < energyCost) {
                gameCtx.showToast(`НУЖНО ${energyCost} ПОЛИМЕРА!`, '#f59e0b');
                return false;
            }

            if (slotIdx >= 0) this.activeSlotIndex = slotIdx;
            this.polymerEnergy -= energyCost;
            const armorCdMult = gameCtx.armor ? gameCtx.armor.gloveCdMult : 1.0;
            this.gloveCooldowns[pIdx] = power.cooldown * armorCdMult * effMult;

            this.vm.triggerGloveCast(power.id, power.hex);
            this.sound.playGloveCast(power.id);
            this._executeOrbitalStrikeFx(tx, tz, power, powMult, areaMult, gameCtx);
            XB.events.emit('hud:sync');
            return true;
        }

        _executeOrbitalStrikeFx(rawX, rawZ, power, powMult, areaMult, gameCtx) {
            const limX = this.map.ARENA_LIMIT_X - 2;
            const limZ = this.map.ARENA_LIMIT_Z - 2;
            const tx = Math.max(-limX, Math.min(limX, Number(rawX) || 0));
            const tz = Math.max(-limZ, Math.min(limZ, Number(rawZ) || 0));
            const ty = this.map.getFloorHeightAt(tx, tz, 2.0);
            const strikePt = new THREE.Vector3(tx, ty, tz);
            const skyTop = new THREE.Vector3(tx, ty + 115, tz);

            // Massive multi-layered orbital cannon laser beam
            this._spawnTracer(skyTop, strikePt, 0xfacc15, 2.1);
            this._spawnTracer(skyTop, strikePt, 0xf97316, 1.35);
            this._spawnTracer(skyTop, strikePt, 0xffffff, 0.65);

            const blastR = power.radius * areaMult; // Base 100m!
            this._spawnShockwave(strikePt, Math.min(28, blastR * 0.25), 0xffffff, 0.45);
            this._spawnShockwave(strikePt, blastR * 0.55, 0xf97316, 0.65);
            this._spawnShockwave(strikePt, blastR, power.hex, 0.85);
            this._spawnParticles(strikePt, power.hex, 42, 24);
            this.sound.playExplosion();
            XB.events.emit('camera:shake', { intensity: 0.65 });

            let hitCount = 0;
            for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                const a = this.enemies.aliens[i];
                if (a.dying) continue;
                const ap = a.group.position;
                const dXZ = Math.hypot(ap.x - tx, ap.z - tz);
                if (dXZ <= blastR + a.radius) {
                    a.burnTimer = Math.max(a.burnTimer, 6.5);
                    a.shockTimer = Math.max(a.shockTimer, 2.8);
                    a.polymerCoatTimer = Math.max(a.polymerCoatTimer, 5.0);
                    const coreMult = dXZ <= 28 ? 1.35 : 1.0;
                    hitCount++;
                    this.damageAlien(
                        a,
                        power.power * powMult * coreMult,
                        ap.clone().add(new THREE.Vector3(0, 1.4, 0)),
                        power.hex,
                        false,
                        1.75,
                        gameCtx
                    );
                }
            }
            gameCtx.showToast(`ОРБИТАЛЬНЫЙ УДАР (${Math.round(blastR)}М): СОЖЖЕНО ${hitCount}`, power.color);
        }

        /**
         * Apex Armor Ultimate Passive: when shield hits 0, explodes ALL current Polymer into a 360° protective wave!
         */
        triggerShieldBreakPolymerNova(gameCtx) {
            if (this.shieldBreakNovaCooldown > 0 || this.polymerEnergy < 12) return false;
            const consumed = this.polymerEnergy;
            this.polymerEnergy = 0;
            this.shieldBreakNovaCooldown = 8.0;
            this.emergencyInvulnTimer = 1.6;

            const pPos = gameCtx.playerPos;
            const radius = 12 + consumed * 0.16; // Up to 28m+ wave!
            const dmg = Math.round(95 + consumed * 3.8);

            this.sound.playExplosion();
            this.sound.playGloveCast('knockback');
            XB.events.emit('camera:shake', { intensity: 0.36 });

            const center = pPos.clone().add(new THREE.Vector3(0, 1.4, 0));
            this._spawnShockwave(center, radius, 0x4ade80, 0.52);
            this._spawnShockwave(center, radius * 0.75, 0x67e8f9, 0.42);
            this._spawnParticles(center, 0x4ade80, 32, 16);

            // Launch 18 radial visible polymer energy bolts outward!
            for (let k = 0; k < 18; k++) {
                const ang = (k / 18) * Math.PI * 2;
                const dir = new THREE.Vector3(Math.cos(ang), 0.06, Math.sin(ang)).normalize();
                const boltMesh = new THREE.Mesh(
                    new THREE.OctahedronGeometry(0.32, 0),
                    new THREE.MeshBasicMaterial({ color: 0x4ade80 })
                );
                boltMesh.position.copy(center);
                this.scene.add(boltMesh);
                this.playerOrbs.push({
                    mesh: boltMesh,
                    vel: dir.multiplyScalar(36),
                    damage: Math.round(dmg * 0.45),
                    blastRadius: 4.5,
                    life: 0.9,
                    ratio: 0.8,
                    kind: 'polymer_wave'
                });
            }

            // Violent 360° knockback, shock, and damage on all nearby enemies
            for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                const a = this.enemies.aliens[i];
                if (a.dying) continue;
                const d = a.group.position.distanceTo(pPos);
                if (d <= radius + a.radius) {
                    const pushDir = this._vTmpDir.copy(a.group.position).sub(pPos).setY(0).normalize();
                    a.knockVel.addScaledVector(pushDir, 28);
                    a.shockTimer = Math.max(a.shockTimer, 3.8);
                    const hitPos = this._vTmpPos.set(a.group.position.x, a.group.position.y + 1.4, a.group.position.z);
                    this.damageAlien(a, dmg, hitPos, 0x4ade80, false, 1.75, gameCtx);
                }
            }

            // Vaporize nearby enemy projectiles
            for (let b = this.enemies.enemyBullets.length - 1; b >= 0; b--) {
                const bul = this.enemies.enemyBullets[b];
                if (bul.mesh.position.distanceTo(pPos) <= 18) {
                    if (this.enemies.releaseEnemyBullet) {
                        this.enemies.releaseEnemyBullet(bul);
                    } else {
                        if (bul.ringMesh) this.scene.remove(bul.ringMesh);
                        this.scene.remove(bul.mesh);
                    }
                    this.enemies.enemyBullets.splice(b, 1);
                }
            }

            gameCtx.restoreShield(38); // Emergency flicker shield
            this.polymerEnergy = 0; // Ensure all polymer is fully discharged by the emergency wave
            gameCtx.showToast(`АВАРИЙНЫЙ ВЫБРОС ПОЛИМЕРА (${Math.round(consumed)} ЭН)!`, '#4ade80');
            return true;
        }

        // =====================================================================
        // WEAPON FIRING: 12 WEAPONS + INFINITE-CHARGE POLYMER SPHERE "ГЕЛИОС-П"
        // =====================================================================
        launchPolymerBeam(weaponIdx, weaponCfg, stats, chargeSeconds, pumpedPolymer, gameCtx) {
            return this.launchPolymerSphere(weaponIdx, weaponCfg, stats, chargeSeconds, pumpedPolymer, gameCtx);
        }

        launchPolymerSphere(weaponIdx, weaponCfg, stats, chargeSeconds, pumpedPolymer, gameCtx) {
            const muzzleWorld = this.vm.getMuzzleWorldPos();
            this.vm.onWeaponFire(weaponIdx, weaponCfg, stats.recoilMult);
            this.sound.playPolySphereLaunch(chargeSeconds);

            const dmgMult = (gameCtx.armor ? gameCtx.armor.weaponDmgMult : 1.0)
                * (this.polymerFireBuffTimer > 0 ? 1.4 : 1.0);
            const effCharge = Math.max(0.08, chargeSeconds);
            const chargeScale = 0.75 + effCharge * 1.48 + (pumpedPolymer / 100) * 1.15;
            const sphereDamage = Math.round(stats.damage * dmgMult * chargeScale);
            const blastRadius = 6.2 + Math.min(34.0, effCharge * 4.8 + pumpedPolymer * 0.045);
            const orbRadius = Math.min(2.6, 0.44 + Math.sqrt(effCharge) * 0.66);

            XB.events.emit('camera:shake', { intensity: Math.min(0.65, 0.16 + effCharge * 0.09) });

            const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
            const sphereGroup = new THREE.Group();
            const coreColor = effCharge > 3.0 ? 0xfacc15 : (effCharge > 1.2 ? 0x67e8f9 : 0x4ade80);

            const core = new THREE.Mesh(
                new THREE.SphereGeometry(orbRadius, 16, 16),
                new THREE.MeshBasicMaterial({ color: coreColor })
            );
            const cage = new THREE.Mesh(
                new THREE.IcosahedronGeometry(orbRadius * 1.38, 1),
                new THREE.MeshBasicMaterial({ color: 0x34d399, wireframe: true, transparent: true, opacity: 0.72 })
            );
            const halo = new THREE.Mesh(
                new THREE.TorusGeometry(orbRadius * 1.62, Math.max(0.05, orbRadius * 0.12), 8, 24),
                new THREE.MeshBasicMaterial({ color: 0xa7f3d0, transparent: true, opacity: 0.78 })
            );
            sphereGroup.add(core, cage, halo);
            sphereGroup.position.copy(muzzleWorld);
            this.scene.add(sphereGroup);

            const speed = 36 + Math.min(18, effCharge * 2.5);
            this.playerOrbs.push({
                mesh: sphereGroup,
                vel: dir.multiplyScalar(speed),
                gravity: 0,
                damage: sphereDamage,
                blastRadius,
                life: 4.5,
                ratio: Math.min(3.5, 0.45 + effCharge * 0.55),
                kind: 'polymer_sphere',
                zapTick: 0,
                orbRadius
            });
        }

        _collectTargetMeshes(includeWaveButtons) {
            const targetMeshes = [];
            if (includeWaveButtons) {
                for (let i = 0; i < this.map.waveButtonMeshes.length; i++) targetMeshes.push(this.map.waveButtonMeshes[i]);
            }
            const aliens = this.enemies.aliens;
            for (let i = 0; i < aliens.length; i++) {
                const a = aliens[i];
                if (!a.dying) {
                    if (a.hitMeshes && a.hitMeshes.length > 0) {
                        for (let k = 0; k < a.hitMeshes.length; k++) targetMeshes.push(a.hitMeshes[k]);
                    } else {
                        targetMeshes.push(a.group);
                    }
                }
            }
            const barrels = this.map.barrels;
            for (let i = 0; i < barrels.length; i++) {
                if (barrels[i].alive) targetMeshes.push(barrels[i].group);
            }
            const covers = this.map.coverMeshes;
            for (let i = 0; i < covers.length; i++) targetMeshes.push(covers[i]);
            if (this.map.dynamicCoverMeshes && this.map.dynamicCoverMeshes.length > 0) {
                const dyn = this.map.dynamicCoverMeshes;
                for (let i = 0; i < dyn.length; i++) targetMeshes.push(dyn[i]);
            }
            return targetMeshes;
        }

        fireWeapon(weaponIdx, weaponCfg, stats, gameCtx) {
            const muzzleWorld = this.vm.getMuzzleWorldPos();
            this.vm.onWeaponFire(weaponIdx, weaponCfg, stats.recoilMult);
            this.sound.playShoot(weaponCfg.id);
            this.shotCounter++;

            const dmgMult = (gameCtx.armor ? gameCtx.armor.weaponDmgMult : 1.0)
                * (this.polymerFireBuffTimer > 0 ? 1.4 : 1.0);
            const triggerPolyBurst = stats.polyBurst && (this.shotCounter % 4 === 0);

            // 1. FLAMETHROWER (pooled puffs)
            if (weaponCfg.kind === 'flame') {
                const dir = this._vTmpDir.set(
                    (Math.random() - 0.5) * stats.spread,
                    (Math.random() - 0.5) * stats.spread,
                    -1
                ).normalize().applyQuaternion(this.camera.quaternion);

                let f = this._freeFlames.length > 0 ? this._freeFlames.pop() : null;
                const wantCol = Math.random() > 0.35 ? 0xff6b2b : 0xfacc15;
                if (!f) {
                    const puff = new THREE.Mesh(
                        this._flameGeo,
                        new THREE.MeshBasicMaterial({ color: wantCol, transparent: true, opacity: 0.9 })
                    );
                    this.scene.add(puff);
                    f = { mesh: puff, vel: new THREE.Vector3(), hitSet: new Set() };
                } else {
                    if (f.mesh.material && f.mesh.material.color) f.mesh.material.color.setHex(wantCol);
                    f.mesh.material.opacity = 0.9;
                    f.mesh.scale.setScalar(1);
                    f.mesh.visible = true;
                    f.hitSet.clear();
                }
                if (this.flamePuffs.length >= this._maxFlames) {
                    const old = this.flamePuffs.shift();
                    old.mesh.visible = false;
                    old.hitSet.clear();
                    this._freeFlames.push(old);
                }
                f.mesh.position.copy(muzzleWorld);
                f.vel.copy(dir).multiplyScalar(27 + Math.random() * 4);
                f.damage = stats.damage * dmgMult;
                f.life = 0.58;
                f.maxLife = 0.58;
                this.flamePuffs.push(f);
                return;
            }

            // 2. CRYO GRENADE LAUNCHER ("МЕТЕЛЬ")
            if (weaponCfg.kind === 'cryo_grenade') {
                const dir = new THREE.Vector3(0, 0.14, -1).applyQuaternion(this.camera.quaternion).normalize();
                const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 1), new THREE.MeshBasicMaterial({ color: 0x67e8f9 }));
                orb.position.copy(muzzleWorld);
                this.scene.add(orb);
                this.playerOrbs.push({
                    mesh: orb,
                    vel: dir.multiplyScalar(32),
                    gravity: 16,
                    damage: Math.round(stats.damage * dmgMult),
                    blastRadius: 8.2,
                    life: 3.2,
                    ratio: 0.8,
                    kind: 'cryo'
                });
                return;
            }

            // 2b. SINGULARITY BLACK HOLE LAUNCHER ("ГОРИЗОНТ")
            if (weaponCfg.kind === 'black_hole') {
                const dir = new THREE.Vector3(0, 0.04, -1).applyQuaternion(this.camera.quaternion).normalize();
                const orb = new THREE.Group();
                orb.add(
                    new THREE.Mesh(new THREE.SphereGeometry(0.45, 14, 14), new THREE.MeshBasicMaterial({ color: 0x090d16 })),
                    new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.08, 8, 20), new THREE.MeshBasicMaterial({ color: 0x67e8f9 }))
                );
                orb.position.copy(muzzleWorld);
                this.scene.add(orb);
                this.playerOrbs.push({
                    mesh: orb,
                    vel: dir.multiplyScalar(27),
                    gravity: 0,
                    damage: Math.round(stats.damage * dmgMult),
                    blastRadius: 11.5,
                    life: 2.6,
                    ratio: 1.4,
                    kind: 'black_hole',
                    orbRadius: 0.75
                });
                return;
            }

            // 3. HYDRA TRIPLE HOMING MICRO-MISSILES ("ГИДРА-3")
            if (weaponCfg.kind === 'micro_missile') {
                for (let m = 0; m < 3; m++) {
                    const spreadDir = new THREE.Vector3((m - 1) * 0.09, 0.04, -1).applyQuaternion(this.camera.quaternion).normalize();
                    const rocket = new THREE.Mesh(
                        new THREE.ConeGeometry(0.14, 0.45, 6),
                        new THREE.MeshBasicMaterial({ color: 0xf43f5e })
                    );
                    rocket.rotation.x = Math.PI / 2;
                    rocket.position.copy(muzzleWorld);
                    this.scene.add(rocket);
                    this.playerOrbs.push({
                        mesh: rocket,
                        vel: spreadDir.multiplyScalar(29),
                        gravity: 0,
                        damage: Math.round(stats.damage * dmgMult),
                        blastRadius: 4.8,
                        life: 3.4,
                        ratio: 0.55,
                        kind: 'homing'
                    });
                }
                return;
            }

            const targetMeshes = this._collectTargetMeshes(gameCtx.waveState === 'INTERMISSION');

            // 4. TESLA ARC «ЗЕВС»
            if (weaponCfg.kind === 'tesla') {
                this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
                const hits = this.raycaster.intersectObjects(targetMeshes, true);
                let firstAlien = null;
                let endPoint = new THREE.Vector3();
                this.raycaster.ray.at(58, endPoint);

                for (const h of hits) {
                    if (h.object.userData.isWaveButton && gameCtx.waveState === 'INTERMISSION') {
                        gameCtx.onWaveButtonHit();
                        endPoint.copy(h.point);
                        break;
                    }
                    if (h.object.userData.barrel && h.object.userData.barrel.alive) {
                        this._detonateBarrel(h.object.userData.barrel, gameCtx);
                        endPoint.copy(h.point);
                        break;
                    }
                    if (h.object.userData.isCover) {
                        endPoint.copy(h.point);
                        this._spawnParticles(h.point, weaponCfg.color, 6, 5);
                        break;
                    }
                    const alien = h.object.userData.alien;
                    if (alien && !alien.dying && alien.hp > 0) {
                        firstAlien = alien;
                        endPoint.copy(h.point);
                        break;
                    }
                }

                this._spawnTracer(muzzleWorld, endPoint, weaponCfg.color, weaponCfg.beamThickness);

                if (firstAlien) {
                    let anyKill = false;
                    const hitChain = new Set([firstAlien]);
                    let currPos = endPoint.clone();
                    firstAlien.shockTimer = 1.8;
                    firstAlien._turretIgnoreTimer = Math.max(firstAlien._turretIgnoreTimer || 0, 5.5);
                    firstAlien.aggroTurret = null;
                    if (this.damageAlien(firstAlien, stats.damage * dmgMult, endPoint, weaponCfg.color, false, stats.critMult, gameCtx)) {
                        anyKill = true;
                    }

                    for (let bounce = 0; bounce < 4; bounce++) {
                        let nextAlien = null;
                        let bestDistSq = 15.5 * 15.5;
                        for (let ci = 0; ci < this.enemies.aliens.length; ci++) {
                            const cand = this.enemies.aliens[ci];
                            if (hitChain.has(cand) || cand.dying || cand.hp <= 0) continue;
                            const cp = cand.group.position;
                            const dx = cp.x - currPos.x;
                            const dy = (cp.y + 1.4) - currPos.y;
                            const dz = cp.z - currPos.z;
                            const dSq = dx * dx + dy * dy + dz * dz;
                            if (dSq < bestDistSq) {
                                bestDistSq = dSq;
                                nextAlien = cand;
                            }
                        }
                        if (!nextAlien) break;
                        hitChain.add(nextAlien);
                        const nextPos = this._vTmpBounce.set(nextAlien.group.position.x, nextAlien.group.position.y + 1.4, nextAlien.group.position.z);
                        this._spawnTracer(currPos, nextPos, 0x34d399, 0.065);
                        nextAlien.shockTimer = 1.6;
                        if (this.damageAlien(nextAlien, stats.damage * dmgMult * 0.8, nextPos, 0x6ee7b7, false, stats.critMult, gameCtx)) {
                            anyKill = true;
                        }
                        currPos.copy(nextPos);
                    }
                    this.sound.playHit(anyKill);
                    XB.events.emit('combat:hit', { kill: anyKill });
                }
                return;
            }

            // 5. HITSCAN (Rifle, Shotgun, Minigun, SMG, Railgun, SCAR-H, Snipers)
            let anyHit = false;
            let anyKill = false;
            const aimSpreadMult = gameCtx.isAiming ? 0.3 : 1.0;

            for (let p = 0; p < weaponCfg.pellets; p++) {
                const sx = (Math.random() - 0.5) * 2 * stats.spread * aimSpreadMult;
                const sy = (Math.random() - 0.5) * 2 * stats.spread * aimSpreadMult;

                this.raycaster.setFromCamera(this._vRayScreen.set(sx, sy), this.camera);
                const hits = this.raycaster.intersectObjects(targetMeshes, true);

                const endPoint = this._vRayEnd;
                this.raycaster.ray.at(240, endPoint);

                const hitAliensThisRay = new Set();

                for (const h of hits) {
                    if (h.object.userData.isWaveButton && gameCtx.waveState === 'INTERMISSION') {
                        gameCtx.onWaveButtonHit();
                        endPoint.copy(h.point);
                        break;
                    }
                    if (h.object.userData.barrel && h.object.userData.barrel.alive) {
                        this._detonateBarrel(h.object.userData.barrel, gameCtx);
                        endPoint.copy(h.point);
                        if (!weaponCfg.piercing) break;
                    }
                    if (h.object.userData.isCover) {
                        endPoint.copy(h.point);
                        this._spawnParticles(h.point, weaponCfg.color, 4, 4);
                        break;
                    }
                    const alien = h.object.userData.alien;
                    if (alien && !alien.dying && alien.hp > 0 && !hitAliensThisRay.has(alien)) {
                        if (h.object.userData.isEnemyShield && !weaponCfg.piercing) {
                            this.sound.playShieldBlock();
                            this._spawnParticles(h.point, 0x34d399, 6, 6);
                            this.damageAlien(alien, stats.damage * dmgMult * 0.2, h.point, 0x34d399, false, stats.critMult, gameCtx);
                            hitAliensThisRay.add(alien);
                            anyHit = true;
                            endPoint.copy(h.point);
                            break;
                        }

                        hitAliensThisRay.add(alien);
                        alien._turretIgnoreTimer = Math.max(alien._turretIgnoreTimer || 0, 5.5);
                        alien.aggroTurret = null;
                        if (weaponCfg.empWeapon) {
                            alien._shieldedTimer = 0;
                            alien._revealTimer = 4.0;
                            alien.shockTimer = Math.max(alien.shockTimer, 2.0);
                        }
                        if (stats.cryoHit > 0) alien.shockTimer = Math.max(alien.shockTimer, stats.cryoHit);
                        if (stats.shockHit > 0) alien.shockTimer = Math.max(alien.shockTimer, stats.shockHit);
                        if (stats.polyRestore > 0) this.polymerEnergy = Math.min(this.maxPolymerEnergy, this.polymerEnergy + stats.polyRestore);

                        const isHead = (h.object.userData.hitPart === 'head');
                        const dmg = stats.damage * dmgMult * (isHead ? stats.critMult : 1.0);
                        const killed = this.damageAlien(alien, dmg, h.point, weaponCfg.color, isHead, stats.critMult, gameCtx);
                        anyHit = true;
                        if (killed) anyKill = true;

                        // Attachment Core Perk: every 4th shot triggers small plasma splash!
                        if (triggerPolyBurst && p === 0) {
                            this._spawnShockwave(h.point, 4.2, 0xf97316, 0.24);
                            for (let ni = 0; ni < this.enemies.aliens.length; ni++) {
                                const nearby = this.enemies.aliens[ni];
                                if (!nearby.dying && nearby !== alien && nearby.group.position.distanceTo(h.point) < 4.5) {
                                    const nPos = this._vTmpPos.set(nearby.group.position.x, nearby.group.position.y + 1.3, nearby.group.position.z);
                                    this.damageAlien(nearby, dmg * 0.55, nPos, 0xf97316, false, stats.critMult, gameCtx);
                                }
                            }
                        }

                        if (!weaponCfg.piercing) {
                            endPoint.copy(h.point);
                            break;
                        }
                    }
                }

                this._spawnTracer(muzzleWorld, endPoint, weaponCfg.color, weaponCfg.beamThickness);
            }

            if (anyHit) {
                this.sound.playHit(anyKill);
                XB.events.emit('combat:hit', { kill: anyKill });
            }
        }

        launchNovaOrb(weaponIdx, weaponCfg, stats, ratio, gameCtx) {
            const muzzleWorld = this.vm.getMuzzleWorldPos();
            this.vm.onWeaponFire(weaponIdx, weaponCfg, stats.recoilMult);
            this.sound.playShoot(weaponCfg.id);
            XB.events.emit('camera:shake', { intensity: Math.min(0.65, 0.18 + ratio * 0.14) });

            const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
            const dmgMult = (gameCtx.armor ? gameCtx.armor.weaponDmgMult : 1.0)
                * (this.polymerFireBuffTimer > 0 ? 1.4 : 1.0);

            const orbRadius = Math.min(2.6, 0.28 + Math.sqrt(Math.max(0.2, ratio)) * 0.48);
            const coreColor = ratio > 3.2 ? 0xfacc15 : (ratio > 1.5 ? 0x67e8f9 : 0xa7f3d0);
            const orbMesh = new THREE.Mesh(new THREE.SphereGeometry(orbRadius, 14, 14), new THREE.MeshBasicMaterial({ color: coreColor }));
            const halo = new THREE.Mesh(new THREE.SphereGeometry(orbRadius * 1.55, 12, 12), new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.45 }));
            orbMesh.add(halo);
            orbMesh.position.copy(muzzleWorld);
            this.scene.add(orbMesh);

            this.playerOrbs.push({
                mesh: orbMesh,
                vel: dir.multiplyScalar(34 + Math.min(22, ratio * 5.0)),
                gravity: 0,
                damage: Math.round(stats.damage * dmgMult * (0.45 + ratio * 1.18)),
                blastRadius: 6.4 + Math.min(34.0, ratio * 5.2),
                life: 4.5,
                ratio,
                orbRadius,
                kind: 'nova'
            });
        }

        _detonatePlayerOrb(o, gameCtx) {
            const pos = o.mesh.position.clone();
            if (o.kind === 'cryo') {
                this.sound.playGloveCast('freeze');
                this._spawnParticles(pos, 0x67e8f9, 22, 12);
                this._spawnShockwave(pos, o.blastRadius, 0x67e8f9, 0.36);
            } else if (o.kind === 'polymer_sphere') {
                this.sound.playExplosion();
                this.sound.playGloveCast('knockback');
                XB.events.emit('camera:shake', { intensity: Math.min(0.55, 0.25 * o.ratio) });
                this._spawnParticles(pos, 0x4ade80, Math.min(48, Math.round(22 + o.ratio * 10)), 16);
                this._spawnShockwave(pos, o.blastRadius, 0x4ade80, 0.48);
                this._spawnShockwave(pos, o.blastRadius * 0.68, 0x67e8f9, 0.36);
                if (o.ratio > 1.6) {
                    this._spawnShockwave(pos, o.blastRadius * 0.4, 0xfacc15, 0.28);
                }
            } else if (o.kind === 'black_hole') {
                this.sound.playExplosion();
                XB.events.emit('camera:shake', { intensity: 0.36 });
                this._spawnParticles(pos, 0x67e8f9, 28, 15);
                this._spawnShockwave(pos, o.blastRadius, 0x38bdf8, 0.48);
                this._spawnShockwave(pos, o.blastRadius * 0.55, 0x0f172a, 0.36);
            } else {
                this.sound.playExplosion();
                XB.events.emit('camera:shake', { intensity: 0.28 * o.ratio });
                this._spawnParticles(pos, o.kind === 'homing' ? 0xf43f5e : 0x4ade80, 20, 12);
                this._spawnShockwave(pos, o.blastRadius, o.kind === 'homing' ? 0xf43f5e : 0x4ade80, 0.35);
            }

            if (gameCtx.waveState === 'INTERMISSION') {
                for (const wb of this.map.waveButtons) {
                    const targetY = wb.aimY !== undefined ? wb.aimY : (wb.y + 2.4);
                    const hitRad = wb.isSkyBeacon ? 6.5 : 2.0;
                    if (pos.distanceTo(new THREE.Vector3(wb.x, targetY, wb.z)) <= o.blastRadius + hitRad) {
                        gameCtx.onWaveButtonHit();
                        break;
                    }
                }
            }

            for (const b of this.map.barrels) {
                if (b.alive && Math.hypot(b.x - pos.x, b.z - pos.z) <= o.blastRadius) {
                    this._detonateBarrel(b, gameCtx);
                }
            }

            let anyHit = false;
            let anyKill = false;
            for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                const a = this.enemies.aliens[i];
                if (a.dying) continue;
                const center = a.group.position.clone().add(new THREE.Vector3(0, 1.5, 0));
                const d = center.distanceTo(pos);
                if (d <= o.blastRadius + a.radius) {
                    const minFalloff = o.kind === 'polymer_sphere' ? 0.55 : 0.35;
                    const innerFull = d <= o.blastRadius * 0.48;
                    const falloff = innerFull ? 1.0 : Math.max(minFalloff, 1 - d / (o.blastRadius + a.radius + 1));
                    if (o.kind === 'cryo') {
                        a.freezeTimer = Math.max(a.freezeTimer, a.cfg.isBoss ? 2.0 : 3.8);
                    } else if (o.kind === 'black_hole') {
                        const pullDir = pos.clone().sub(center).setY(0);
                        const pd = pullDir.length();
                        if (pd > 0.5) {
                            a.knockVel.addScaledVector(pullDir.normalize(), a.cfg.isBoss ? 8 : 22);
                        }
                        a.shockTimer = Math.max(a.shockTimer, 2.8);
                    } else if (o.kind === 'polymer_sphere') {
                        const pushDir = center.clone().sub(pos).setY(0).normalize();
                        a.knockVel.addScaledVector(pushDir, 18 * Math.min(2.0, o.ratio));
                        a.shockTimer = Math.max(a.shockTimer, 2.5);
                        a.polymerCoatTimer = Math.max(a.polymerCoatTimer, 5.0);
                    } else {
                        const pushDir = center.clone().sub(pos).setY(0).normalize();
                        a.knockVel.addScaledVector(pushDir, 9 * falloff);
                    }
                    const killed = this.damageAlien(a, o.damage * falloff, center, o.kind === 'cryo' ? 0x67e8f9 : 0x4ade80, false, 1.75, gameCtx);
                    anyHit = true;
                    if (killed) anyKill = true;
                }
            }
            if (anyHit) {
                this.sound.playHit(anyKill);
                XB.events.emit('combat:hit', { kill: anyKill });
            }
        }

        _detonateBarrel(barrel, gameCtx) {
            if (!barrel.alive) return;
            barrel.alive = false;
            barrel.group.visible = false;

            const pos = new THREE.Vector3(barrel.x, 1.0, barrel.z);
            const isCryo = barrel.kind === 'cryo';
            const color = isCryo ? 0x67e8f9 : 0xf97316;
            const radius = 10.5;

            this.sound.playExplosion();
            XB.events.emit('camera:shake', { intensity: 0.25 });
            this._spawnParticles(pos, color, 24, 13);
            this._spawnShockwave(pos, radius, color, 0.38);

            for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                const a = this.enemies.aliens[i];
                if (a.dying) continue;
                const center = a.group.position.clone().add(new THREE.Vector3(0, 1.4, 0));
                const d = center.distanceTo(pos);
                if (d <= radius) {
                    if (isCryo) a.freezeTimer = Math.max(a.freezeTimer, a.cfg.isBoss ? 2.5 : 5.0);
                    else a.burnTimer = Math.max(a.burnTimer, 4.5);
                    this.damageAlien(a, isCryo ? 85 : 155, center, color, false, 1.75, gameCtx);
                }
            }
        }

        triggerKineticLandSlam(pos, gameCtx) {
            this.sound.playExplosion();
            XB.events.emit('camera:shake', { intensity: 0.24 });
            this._spawnShockwave(pos.clone().add(new THREE.Vector3(0, 0.5, 0)), 10.0, 0xfb923c, 0.34);
            this._spawnParticles(pos.clone().add(new THREE.Vector3(0, 0.5, 0)), 0xfb923c, 16, 10);

            for (let i = this.enemies.aliens.length - 1; i >= 0; i--) {
                const a = this.enemies.aliens[i];
                if (a.dying) continue;
                const d = a.group.position.distanceTo(pos);
                if (d < 10.0) {
                    const push = a.group.position.clone().sub(pos).setY(0).normalize();
                    a.knockVel.addScaledVector(push, 14);
                    this.damageAlien(a, 115, a.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)), 0xfb923c, false, 1.75, gameCtx);
                }
            }
            gameCtx.showToast('УДАР ТИТАНА!', '#fb923c');
        }

        damageAlien(alien, damage, hitPoint, fxColor, isHeadshot, critMult, gameCtx, fxOpts) {
            if (alien.dying || alien.hp <= 0) return false;

            let finalDmg = damage;
            if (alien._shieldedTimer > 0) {
                finalDmg *= isHeadshot ? 0.88 : 0.72;
            }
            if (alien.freezeTimer > 0) finalDmg *= 1.65;
            if (this.polymerFireBuffTimer > 0) {
                alien.burnTimer = Math.max(alien.burnTimer, 3.0);
                alien.polymerCoatTimer = Math.max(alien.polymerCoatTimer, 3.0);
            } else if (alien.polymerCoatTimer > 0) {
                finalDmg *= 1.28;
            }

            alien.hp -= finalDmg;
            alien.hitFlash = 0.12;
            alien.flinchTimer = 0.16;
            alien._revealTimer = 2.2;
            if (!fxOpts || !fxOpts.silentFx) {
                const activeP = this.particles.length;
                if (activeP < 56 || isHeadshot) {
                    const pCount = activeP >= 32 ? (isHeadshot ? 3 : 2) : (isHeadshot ? 8 : 4);
                    this._spawnParticles(hitPoint, fxColor, pCount, 6);
                }
            }

            if (alien.hp <= 0) {
                alien.dying = true;
                alien.deathTimer = 0.65;
                this.sound.playAlienDeath();

                const polyKillGain = (alien.cfg.isBoss ? 36 : 10) * (gameCtx && gameCtx.armor && gameCtx.armor.polyRegenMult ? Math.min(1.5, 0.75 + gameCtx.armor.polyRegenMult * 0.25) : 1.0);
                this.polymerEnergy = Math.min(this.maxPolymerEnergy, this.polymerEnergy + polyKillGain);

                if (gameCtx && gameCtx.armor && gameCtx.armor.lifeStealOnKill > 0 && typeof gameCtx.restoreHpAndShield === 'function') {
                    const steal = gameCtx.armor.lifeStealOnKill;
                    gameCtx.restoreHpAndShield(steal, Math.round(steal * 0.8));
                }

                if (alien.freezeTimer > 0) {
                    if (!this._vTmpIce) this._vTmpIce = new THREE.Vector3();
                    const ap = alien.group.position;
                    this._spawnParticles(this._vTmpIce.set(ap.x, ap.y + 1.5, ap.z), 0x67e8f9, 14, 11);
                    this._spawnShockwave(this._vTmpIce.set(ap.x, ap.y + 1.2, ap.z), 5.5, 0x67e8f9, 0.26);
                }

                gameCtx.onAlienKilled(alien);
                this.spawnLootBurst(alien);
                return true;
            }
            return false;
        }

        // =====================================================================
        // LOOT DROPS: COINS & CRYSTALS
        // =====================================================================
        spawnLootBurst(alien) {
            const basePos = alien.group.position;
            const cfg = alien.cfg;

            const coinCount = cfg.coinsMin + Math.floor(Math.random() * (cfg.coinsMax - cfg.coinsMin + 1));
            const totalCoinVal = coinCount * 15;
            if (totalCoinVal > 0) {
                this._spawnDynamicPickup(basePos.x, basePos.z, 'coin', totalCoinVal);
            }

            if (Math.random() < cfg.crystalChance && cfg.crystalValue > 0) {
                this._spawnDynamicPickup(basePos.x, basePos.z, 'crystal', cfg.crystalValue);
            }

            const supplyChance = cfg.isBoss ? 1.0 : (alien.type === 'brute' ? 0.65 : 0.2);
            if (Math.random() < supplyChance) {
                const r = Math.random();
                const sType = r < 0.28 ? 'hp' : (r < 0.54 ? 'shield' : (r < 0.74 ? 'ammo' : (r < 0.88 ? 'boost' : 'medkit')));
                this._spawnDynamicPickup(basePos.x, basePos.z, sType, 1);
            }
        }

        _getSupplyGeo(key, factory) {
            let g = this._supplyGeos.get(key);
            if (!g) {
                g = factory();
                this._supplyGeos.set(key, g);
            }
            return g;
        }

        _getSupplyMat(key, factory) {
            let m = this._supplyMats.get(key);
            if (!m) {
                m = factory();
                this._supplyMats.set(key, m);
            }
            return m;
        }

        _spawnDynamicPickup(x, z, type, value) {
            const countBefore = this.pickups.length;
            const pk = this.spawnPickup(x, z, type, false, value);
            if (this.pickups.length > countBefore) {
                const ang = Math.random() * Math.PI * 2;
                const horiz = 2.5 + Math.random() * 4.5;
                pk.vel = new THREE.Vector3(Math.cos(ang) * horiz, 6.2 + Math.random() * 4.0, Math.sin(ang) * horiz);
                pk.mesh.position.y = 1.25;
            }
            return pk;
        }

        spawnPickup(x, z, forcedType = null, isStatic = false, value = 1) {
            const type = forcedType || 'hp';
            if (!isStatic && (type === 'coin' || type === 'crystal')) {
                const mergeGlobal = this.pickups.length >= 24;
                let fallbackMatch = null;
                for (let i = 0; i < this.pickups.length; i++) {
                    const existing = this.pickups[i];
                    if (existing.isStatic || existing.type !== type) continue;
                    const dist = Math.hypot(existing.mesh.position.x - x, existing.mesh.position.z - z);
                    if (dist <= 7.0) {
                        existing.value += value;
                        existing.life = Math.max(existing.life, 34);
                        const s = type === 'coin'
                            ? Math.min(2.6, 1 + Math.log2(1 + existing.value / 15) * 0.34)
                            : Math.min(2.4, 1 + Math.log2(1 + existing.value) * 0.28);
                        existing.mesh.scale.setScalar(s);
                        return existing;
                    }
                    if (mergeGlobal && !fallbackMatch) fallbackMatch = existing;
                }
                if (fallbackMatch) {
                    fallbackMatch.value += value;
                    fallbackMatch.life = Math.max(fallbackMatch.life, 34);
                    const s = type === 'coin'
                        ? Math.min(2.6, 1 + Math.log2(1 + fallbackMatch.value / 15) * 0.34)
                        : Math.min(2.4, 1 + Math.log2(1 + fallbackMatch.value) * 0.28);
                    fallbackMatch.mesh.scale.setScalar(s);
                    return fallbackMatch;
                }
            }
            if (!isStatic && this.pickups.length >= 48) {
                for (let i = 0; i < this.pickups.length; i++) {
                    const existing = this.pickups[i];
                    if (!existing.isStatic && existing.type === type) {
                        existing.value += value;
                        existing.life = Math.max(existing.life, 34);
                        return existing;
                    }
                }
                if (this.pickups.length >= 60) {
                    const dropIdx = this.pickups.findIndex(p => !p.isStatic && p.type !== 'coin' && p.type !== 'crystal');
                    const evictIdx = dropIdx >= 0 ? dropIdx : this.pickups.findIndex(p => !p.isStatic);
                    if (evictIdx >= 0) {
                        const old = this.pickups[evictIdx];
                        this.scene.remove(old.mesh);
                        this.pickups.splice(evictIdx, 1);
                    }
                }
            }

            const group = new THREE.Group();

            if (type === 'coin') {
                const disk = new THREE.Mesh(this._coinGeo, this._coinMat);
                const inner = new THREE.Mesh(this._coinInnerGeo, this._coinInnerMat);
                group.add(disk, inner);
                if (value > 15) {
                    group.scale.setScalar(Math.min(2.4, 1 + Math.log2(1 + value / 15) * 0.32));
                }
            } else if (type === 'crystal') {
                const cColor = value >= 4 ? 0xf59e0b : (value >= 2 ? 0x38bdf8 : 0x4ade80);
                let cMat = this._crystalMats.get(cColor);
                if (!cMat) {
                    cMat = new THREE.MeshBasicMaterial({ color: cColor });
                    this._crystalMats.set(cColor, cMat);
                }
                const shard = new THREE.Mesh(this._crystalGeo, cMat);
                shard.scale.set(0.72, 1.35, 0.72);
                const halo = new THREE.Mesh(
                    this._getSupplyGeo('crystalHalo', () => new THREE.TorusGeometry(0.5, 0.045, 6, 16)),
                    this._getSupplyMat('crystalHaloMat', () => new THREE.MeshBasicMaterial({ color: 0xecfdf5, transparent: true, opacity: 0.75 }))
                );
                halo.rotation.x = Math.PI / 2;
                group.add(shard, halo);
            } else if (type === 'medkit' || type === 'hp') {
                const box = new THREE.Mesh(
                    this._getSupplyGeo('medBox', () => new THREE.BoxGeometry(0.76, 0.52, 0.46)),
                    this._getSupplyMat('medBoxMat', () => new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 }))
                );
                const crossMat = this._getSupplyMat('medCrossMat', () => new THREE.MeshBasicMaterial({ color: 0x22c55e }));
                const c1 = new THREE.Mesh(this._getSupplyGeo('medC1', () => new THREE.BoxGeometry(0.36, 0.12, 0.5)), crossMat);
                const c2 = new THREE.Mesh(this._getSupplyGeo('medC2', () => new THREE.BoxGeometry(0.12, 0.36, 0.5)), crossMat);
                group.add(box, c1, c2);
            } else if (type === 'boost') {
                const core = new THREE.Mesh(
                    this._getSupplyGeo('boostCore', () => new THREE.CylinderGeometry(0.24, 0.24, 0.8, 8)),
                    this._getSupplyMat('boostCoreMat', () => new THREE.MeshBasicMaterial({ color: 0x38bdf8 }))
                );
                const ring = new THREE.Mesh(
                    this._getSupplyGeo('boostRing', () => new THREE.TorusGeometry(0.42, 0.06, 6, 16)),
                    this._getSupplyMat('boostRingMat', () => new THREE.MeshBasicMaterial({ color: 0x4ade80 }))
                );
                group.add(core, ring);
            } else {
                const gemColor = type === 'shield' ? 0x34d399 : 0xfacc15;
                group.add(new THREE.Mesh(
                    this._getSupplyGeo('gemGeo', () => new THREE.OctahedronGeometry(0.5, 0)),
                    this._getSupplyMat('gemMat_' + gemColor, () => new THREE.MeshBasicMaterial({ color: gemColor }))
                ));
            }

            group.position.set(x, 1.0, z);
            this.scene.add(group);
            const pkObj = { mesh: group, type, value, life: isStatic ? 99999 : 34, isStatic, vel: null, baseY: 0.85 };
            this.pickups.push(pkObj);
            return pkObj;
        }

        /**
         * Automatically vacuums all remaining dropped Coins & Crystals across the entire arena when a wave ends!
         */
        collectRemainingWaveLoot(gameCtx) {
            let coinsCollected = 0;
            let crystalsCollected = 0;
            let count = 0;
            const target = (gameCtx && gameCtx.playerPos)
                ? new THREE.Vector3(gameCtx.playerPos.x, gameCtx.playerPos.y + 1.4, gameCtx.playerPos.z)
                : new THREE.Vector3(0, 1.4, 0);

            for (let i = this.pickups.length - 1; i >= 0; i--) {
                const pk = this.pickups[i];
                if (pk.isStatic) continue;
                if (pk.type === 'coin' || pk.type === 'crystal') {
                    const pColor = pk.type === 'crystal' ? 0x67e8f9 : 0xfacc15;
                    this._spawnTracer(pk.mesh.position, target, pColor, 0.08);
                    this._spawnParticles(pk.mesh.position, pColor, 5, 7);
                    if (pk.type === 'coin') coinsCollected += pk.value;
                    else crystalsCollected += pk.value;
                    count++;

                    if (gameCtx && gameCtx.onCollectPickup) gameCtx.onCollectPickup(pk, true);
                    this.scene.remove(pk.mesh);
                    this.pickups.splice(i, 1);
                }
            }
            if (count > 0) {
                this.sound.playCrystal();
            }
            return { coins: coinsCollected, crystals: crystalsCollected, count };
        }

        // =====================================================================
        // UPDATE LOOP
        // =====================================================================
        update(dt, gameCtx) {
            const { playerPos, playerEyeHeight, armor } = gameCtx;

            const polyRegenRate = 6.2 * (armor && armor.polyRegenMult ? armor.polyRegenMult : 1.0);
            this.polymerEnergy = Math.min(this.maxPolymerEnergy, this.polymerEnergy + polyRegenRate * dt);

            for (let i = 0; i < this.gloveCooldowns.length; i++) {
                if (this.gloveCooldowns[i] > 0) this.gloveCooldowns[i] = Math.max(0, this.gloveCooldowns[i] - dt);
            }
            if (this.shieldBreakNovaCooldown > 0) this.shieldBreakNovaCooldown = Math.max(0, this.shieldBreakNovaCooldown - dt);
            if (this.emergencyInvulnTimer > 0) this.emergencyInvulnTimer = Math.max(0, this.emergencyInvulnTimer - dt);

            if (this.aegisShieldTimer > 0) {
                this.aegisShieldTimer = Math.max(0, this.aegisShieldTimer - dt);
                this.shieldDomeMesh.visible = true;
                this.shieldDomeMesh.position.set(playerPos.x, playerPos.y + 1.35, playerPos.z);
                this.shieldDomeMesh.rotation.y += dt * 1.4;
                this.shieldDomeMesh.rotation.x += dt * 0.6;
                this.shieldDomeMesh.scale.setScalar(1.0 + Math.sin(performance.now() * 0.008) * 0.045);
            } else {
                this.shieldDomeMesh.visible = false;
            }

            if (this.polymerFireBuffTimer > 0) this.polymerFireBuffTimer = Math.max(0, this.polymerFireBuffTimer - dt);
            if (this.overdriveTimer > 0) this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);
            if (this.timeSlowTimer > 0) this.timeSlowTimer = Math.max(0, this.timeSlowTimer - dt);
            if (this.timeStopTimer > 0) this.timeStopTimer = Math.max(0, this.timeStopTimer - dt);

            // Gravity Vortex Traps (pull & crush!)
            for (let vi = this.vortexTraps.length - 1; vi >= 0; vi--) {
                const v = this.vortexTraps[vi];
                v.life -= dt;
                v.tick += dt;
                v.mesh.rotation.y += dt * 4.5;
                if (v.tick >= 0.25) {
                    v.tick = 0;
                    for (let ai = this.enemies.aliens.length - 1; ai >= 0; ai--) {
                        const a = this.enemies.aliens[ai];
                        if (a.dying) continue;
                        const dx = v.mesh.position.x - a.group.position.x;
                        const dz = v.mesh.position.z - a.group.position.z;
                        const d = Math.hypot(dx, dz);
                        if (d <= v.radius) {
                            if (d > 1.2) {
                                a.knockVel.x += (dx / d) * (a.cfg.isBoss ? 4 : 11);
                                a.knockVel.z += (dz / d) * (a.cfg.isBoss ? 4 : 11);
                            }
                            a.shockTimer = Math.max(a.shockTimer, 0.5);
                            if (!this._vTmpTrap) this._vTmpTrap = new THREE.Vector3();
                            const ap = a.group.position;
                            this.damageAlien(a, v.dmg * 0.28, this._vTmpTrap.set(ap.x, ap.y + 1.3, ap.z), 0x38bdf8, false, 1.75, gameCtx);
                        }
                    }
                }
                if (v.life <= 0) {
                    this.scene.remove(v.mesh);
                    this.vortexTraps.splice(vi, 1);
                }
            }

            // 1. Enemy Bullets & Grenades (CCD Anti-Tunneling, Stopped by Walls/Crafted Walls/Holo-Shields!)
            if (!this._vPlayerCenter) {
                this._vPlayerCenter = new THREE.Vector3();
                this._vPrevBullet = new THREE.Vector3();
                this._vACenter = new THREE.Vector3();
                this._vPrevOrb = new THREE.Vector3();
            }
            const playerCenter = this._vPlayerCenter.set(playerPos.x, playerPos.y + playerEyeHeight * 0.62, playerPos.z);
            const bulletScale = this.timeStopTimer > 0 ? 0.0 : (this.timeSlowTimer > 0 ? 0.22 : 1.0);
            const prevBulletPos = this._vPrevBullet;
            const releaseBullet = (bul) => {
                if (this.enemies.releaseEnemyBullet) this.enemies.releaseEnemyBullet(bul);
                else this.scene.remove(bul.mesh);
            };

            const dmgTurretFn = gameCtx.onDamageTurret || (gameCtx.building ? (tr, d, att) => gameCtx.building.damageTurret(tr, d, att, gameCtx) : null);

            for (let i = this.enemies.enemyBullets.length - 1; i >= 0; i--) {
                const b = this.enemies.enemyBullets[i];
                const effDt = b.reflected ? dt : dt * bulletScale;
                if (effDt <= 0) continue;

                prevBulletPos.copy(b.mesh.position);
                b.life -= effDt;
                if (b.gravity > 0) b.vel.y -= b.gravity * effDt;
                b.mesh.position.addScaledVector(b.vel, effDt);

                const wallSweep = !b.reflected
                    ? this.map.segmentHitsObstacle(
                        prevBulletPos.x, prevBulletPos.y, prevBulletPos.z,
                        b.mesh.position.x, b.mesh.position.y, b.mesh.position.z,
                        { isEnemyProjectile: true, expand: 0.14 }
                    )
                    : this.map.segmentHitsObstacle(
                        prevBulletPos.x, prevBulletPos.y, prevBulletPos.z,
                        b.mesh.position.x, b.mesh.position.y, b.mesh.position.z,
                        { isEnemyProjectile: false, expand: 0.14 }
                    );

                if (b.isGrenade) {
                    if (b.ringMesh) {
                        const pulse = 1 + Math.sin(performance.now() * 0.015) * 0.14;
                        b.ringMesh.scale.set(pulse, pulse, 1);
                    }
                    const hitGround = b.mesh.position.y <= 0.25 || wallSweep.hit;
                    if (hitGround || b.life <= 0) {
                        const boomPos = wallSweep.hit && wallSweep.point ? wallSweep.point : b.mesh.position.clone();
                        this.sound.playExplosion();
                        this._spawnShockwave(boomPos, b.blastRadius, 0xf97316, 0.3);
                        this._spawnParticles(boomPos, 0xf97316, 14, 9);
                        if (boomPos.distanceTo(playerCenter) <= b.blastRadius &&
                            this.map.hasLineOfSight(boomPos.x, boomPos.y + 0.35, boomPos.z, playerCenter.x, playerCenter.y, playerCenter.z, true)) {
                            gameCtx.damagePlayer(b.damage, boomPos);
                        }
                        if (gameCtx.turrets && gameCtx.turrets.length > 0 && dmgTurretFn) {
                            for (let ti = gameCtx.turrets.length - 1; ti >= 0; ti--) {
                                const tr = gameCtx.turrets[ti];
                                if (!tr || tr.hp <= 0) continue;
                                const tx = tr.pos ? tr.pos.x : tr.x;
                                const ty = tr.pos ? tr.pos.y : tr.y;
                                const tz = tr.pos ? tr.pos.z : tr.z;
                                if (Math.hypot(tx - boomPos.x, tz - boomPos.z) <= b.blastRadius + 1.0 &&
                                    Math.abs(ty + 1.0 - boomPos.y) <= b.blastRadius + 1.8) {
                                    dmgTurretFn(tr, b.damage * (b.turretMult || 1.45), null);
                                }
                            }
                        }
                        releaseBullet(b);
                        this.enemies.enemyBullets.splice(i, 1);
                    }
                    continue;
                }

                if (wallSweep.hit) {
                    const hitPt = wallSweep.point || b.mesh.position;
                    const isHolo = wallSweep.box && wallSweep.box.isShieldScreen;
                    this._spawnParticles(hitPt, isHolo ? 0x34d399 : b.color, isHolo ? 8 : (b.isRocket ? 12 : 4), b.isRocket ? 8 : 4);
                    if (isHolo) this.sound.playShieldBlock();
                    if (b.isRocket && !isHolo) {
                        this._spawnShockwave(hitPt, 3.8, b.color, 0.25);
                        if (wallSweep.box && wallSweep.box.structureRef && gameCtx.onDamageStructure) {
                            gameCtx.onDamageStructure(wallSweep.box.structureRef, b.damage * (b.isAcid ? 1.85 : 1.45), null);
                        }
                        if (hitPt.distanceTo(playerCenter) < 3.8) {
                            gameCtx.damagePlayer(b.damage * 0.65, hitPt, b);
                        }
                    }
                    releaseBullet(b);
                    this.enemies.enemyBullets.splice(i, 1);
                    continue;
                }

                if (!b.reflected && this.aegisShieldTimer > 0 && b.mesh.position.distanceTo(playerCenter) < 2.45) {
                    b.reflected = true;
                    b.vel.negate().multiplyScalar(2.1);
                    b.damage *= 2.5;
                    b.mesh.material.color.setHex(0x34d399);
                    this.sound.playShieldBlock();
                    this._spawnParticles(b.mesh.position, 0x34d399, 7, 6);
                    continue;
                }

                if (b.reflected) {
                    let hitAlien = false;
                    for (const a of this.enemies.aliens) {
                        if (a.dying) continue;
                        const ap = a.group.position;
                        const aCenter = this._vACenter.set(ap.x, ap.y + 1.45 * a.baseScale, ap.z);
                        if (b.mesh.position.distanceTo(aCenter) < a.radius + 0.6) {
                            this.damageAlien(a, b.damage, b.mesh.position, 0x34d399, false, 1.75, gameCtx);
                            hitAlien = true;
                            break;
                        }
                    }
                    if (hitAlien) {
                        releaseBullet(b);
                        this.enemies.enemyBullets.splice(i, 1);
                        continue;
                    }
                } else {
                    let hitTurret = false;
                    if (gameCtx.turrets && gameCtx.turrets.length > 0 && dmgTurretFn) {
                        for (let ti = gameCtx.turrets.length - 1; ti >= 0; ti--) {
                            const tr = gameCtx.turrets[ti];
                            if (!tr || tr.hp <= 0) continue;
                            const tx = tr.pos ? tr.pos.x : tr.x;
                            const ty = tr.pos ? tr.pos.y : tr.y;
                            const tz = tr.pos ? tr.pos.z : tr.z;
                            const dXZ = Math.hypot(b.mesh.position.x - tx, b.mesh.position.z - tz);
                            if (dXZ < 1.38 && b.mesh.position.y >= ty - 0.35 && b.mesh.position.y <= ty + 2.45) {
                                dmgTurretFn(tr, b.damage * (b.turretMult || 1.35), null);
                                if (b.empSlowTurret > 0) {
                                    tr.empSlowTimer = Math.max(tr.empSlowTimer || 0, b.empSlowTurret);
                                }
                                this._spawnParticles(b.mesh.position, b.color, 5, 4);
                                releaseBullet(b);
                                this.enemies.enemyBullets.splice(i, 1);
                                hitTurret = true;
                                break;
                            }
                        }
                    }
                    if (hitTurret) continue;
                    if (b.mesh.position.distanceTo(playerCenter) < 1.35) {
                        gameCtx.damagePlayer(b.damage, b.mesh.position, b);
                        this._spawnParticles(b.mesh.position, b.color, 6, 4);
                        releaseBullet(b);
                        this.enemies.enemyBullets.splice(i, 1);
                        continue;
                    }
                }

                const outBounds = Math.abs(b.mesh.position.x) > this.map.ARENA_LIMIT_X + 1 ||
                                  Math.abs(b.mesh.position.z) > this.map.ARENA_LIMIT_Z + 1;
                if (outBounds || b.life <= 0) {
                    releaseBullet(b);
                    this.enemies.enemyBullets.splice(i, 1);
                }
            }

            // 2. Player Orbs (Nova, Cryo Grenade, Homing Micro-Missiles, Infinite-Charge Polymer Sphere)
            const prevOrbPos = this._vPrevOrb;
            for (let i = this.playerOrbs.length - 1; i >= 0; i--) {
                const o = this.playerOrbs[i];
                prevOrbPos.copy(o.mesh.position);
                o.life -= dt;
                if (o.gravity > 0) o.vel.y -= o.gravity * dt;

                if (o.kind === 'homing') {
                    let bestAlien = null;
                    let bestDist = 42;
                    for (const a of this.enemies.aliens) {
                        if (a.dying) continue;
                        const d = o.mesh.position.distanceTo(a.group.position);
                        if (d < bestDist) { bestDist = d; bestAlien = a; }
                    }
                    if (bestAlien) {
                        const targetPt = bestAlien.group.position.clone().add(new THREE.Vector3(0, 1.4, 0));
                        const desiredDir = targetPt.sub(o.mesh.position).normalize().multiplyScalar(32);
                        o.vel.lerp(desiredDir, Math.min(1, dt * 6.5));
                    }
                }

                o.mesh.position.addScaledVector(o.vel, dt);
                if (o.kind === 'homing') {
                    o.mesh.lookAt(o.mesh.position.clone().add(o.vel));
                    o.trailAcc = (o.trailAcc || 0) + dt;
                    if (o.trailAcc >= 0.07) {
                        o.trailAcc = 0;
                        this._spawnParticles(o.mesh.position, 0xf43f5e, 1, 2.5);
                    }
                } else {
                    o.mesh.rotation.y += dt * 7;
                }
                if (o.kind === 'black_hole') {
                    o.mesh.rotation.y += dt * 6;
                    o.pullAcc = (o.pullAcc || 0) + dt;
                    if (o.pullAcc >= 0.08) {
                        o.pullAcc = 0;
                        for (const a of this.enemies.aliens) {
                            if (a.dying) continue;
                            const dx = o.mesh.position.x - a.group.position.x;
                            const dz = o.mesh.position.z - a.group.position.z;
                            const d = Math.hypot(dx, dz);
                            if (d < 10.5 && d > 1.2) {
                                a.knockVel.x += (dx / d) * (a.cfg.isBoss ? 4 : 11);
                                a.knockVel.z += (dz / d) * (a.cfg.isBoss ? 4 : 11);
                            }
                        }
                    }
                }
                if (o.kind === 'polymer_sphere') {
                    o.mesh.rotation.x += dt * 5;
                    // Radiation arcs while flying!
                    o.zapTick += dt;
                    if (o.zapTick >= 0.09) {
                        o.zapTick = 0;
                        const zapR = (o.orbRadius || 0.6) + 3.8;
                        for (const a of this.enemies.aliens) {
                            if (a.dying) continue;
                            const aCenter = a.group.position.clone().add(new THREE.Vector3(0, 1.4 * a.baseScale, 0));
                            if (o.mesh.position.distanceTo(aCenter) <= zapR + a.radius) {
                                this._spawnTracer(o.mesh.position, aCenter, 0x67e8f9, 0.055);
                                a.shockTimer = Math.max(a.shockTimer, 0.6);
                                this.damageAlien(a, Math.round(o.damage * 0.14), aCenter, 0x67e8f9, false, 1.75, gameCtx);
                            }
                        }
                    }
                }

                const orbWallHit = this.map.segmentHitsObstacle(
                    prevOrbPos.x, prevOrbPos.y, prevOrbPos.z,
                    o.mesh.position.x, o.mesh.position.y, o.mesh.position.z,
                    { isEnemyProjectile: false, expand: 0.16 }
                );

                let detonate = false;
                if (orbWallHit.hit && orbWallHit.point) {
                    o.mesh.position.copy(orbWallHit.point);
                    detonate = true;
                } else if (o.life <= 0 || o.mesh.position.y <= 0.25 ||
                    Math.abs(o.mesh.position.x) > this.map.ARENA_LIMIT_X + 1 ||
                    Math.abs(o.mesh.position.z) > this.map.ARENA_LIMIT_Z + 1) {
                    detonate = true;
                } else if (gameCtx.waveState === 'INTERMISSION') {
                    for (const wb of this.map.waveButtons) {
                        const targetY = wb.aimY !== undefined ? wb.aimY : (wb.y + 2.4);
                        const hitRad = wb.isSkyBeacon ? 5.6 : 2.2;
                        if (o.mesh.position.distanceTo(new THREE.Vector3(wb.x, targetY, wb.z)) < hitRad) {
                            detonate = true;
                            break;
                        }
                    }
                }
                if (!detonate) {
                    const orbHitR = o.orbRadius ? o.orbRadius + 0.7 : 1.0;
                    for (const a of this.enemies.aliens) {
                        if (a.dying) continue;
                        const aCenter = a.group.position.clone().add(new THREE.Vector3(0, 1.45 * a.baseScale, 0));
                        if (o.mesh.position.distanceTo(aCenter) < a.radius + orbHitR) {
                            detonate = true;
                            break;
                        }
                    }
                }
                if (detonate) {
                    this._detonatePlayerOrb(o, gameCtx);
                    this.scene.remove(o.mesh);
                    this.playerOrbs.splice(i, 1);
                }
            }

            // 3. Flame Puffs
            for (let i = this.flamePuffs.length - 1; i >= 0; i--) {
                const f = this.flamePuffs[i];
                f.life -= dt;
                f.mesh.position.addScaledVector(f.vel, dt);
                f.vel.multiplyScalar(Math.exp(-1.8 * dt));
                f.mesh.position.y += dt * 1.1;

                const progress = 1 - f.life / f.maxLife;
                f.mesh.scale.setScalar(1 + progress * 3.8);
                f.mesh.material.opacity = Math.max(0, (1 - progress) * 0.85);

                const hitWall = this.map.pointInsideObstacle(f.mesh.position);
                if (!hitWall) {
                    const fx = f.mesh.position.x, fy = f.mesh.position.y, fz = f.mesh.position.z;
                    if (gameCtx.waveState === 'INTERMISSION') {
                        for (let wbi = 0; wbi < this.map.waveButtons.length; wbi++) {
                            const wb = this.map.waveButtons[wbi];
                            const dx = fx - wb.x, dy = fy - (wb.y + 2.4), dz = fz - wb.z;
                            if (dx * dx + dy * dy + dz * dz < 2.4 * 2.4) {
                                gameCtx.onWaveButtonHit();
                            }
                        }
                    }
                    const puffRadius = 0.72 + progress * 1.5;
                    for (let j = this.enemies.aliens.length - 1; j >= 0; j--) {
                        const a = this.enemies.aliens[j];
                        if (a.dying || f.hitSet.has(a)) continue;
                        const ap = a.group.position;
                        const dx = fx - ap.x;
                        const dy = fy - (ap.y + 1.35 * a.baseScale);
                        const dz = fz - ap.z;
                        const hitR = a.radius + puffRadius;
                        if (dx * dx + dy * dy + dz * dz < hitR * hitR) {
                            f.hitSet.add(a);
                            a.burnTimer = 3.5;
                            const killed = this.damageAlien(a, f.damage, f.mesh.position, 0xff6b2b, false, 1.75, gameCtx);
                            XB.events.emit('combat:hit', { kill: killed });
                        }
                    }
                }
                if (f.life <= 0 || hitWall) {
                    f.mesh.visible = false;
                    f.hitSet.clear();
                    if (this._freeFlames.length < this._maxFlames) {
                        this._freeFlames.push(f);
                    } else {
                        this.scene.remove(f.mesh);
                    }
                    this.flamePuffs.splice(i, 1);
                }
            }

            // 4. Fire Pools
            for (let i = this.firePools.length - 1; i >= 0; i--) {
                const fp = this.firePools[i];
                fp.life -= dt;
                fp.tick += dt;
                fp.mesh.material.opacity = Math.max(0, (fp.life / fp.maxLife) * 0.65);
                if (fp.tick >= 0.35) {
                    fp.tick = 0;
                    for (let j = this.enemies.aliens.length - 1; j >= 0; j--) {
                        const a = this.enemies.aliens[j];
                        if (a.dying) continue;
                        const d = Math.hypot(a.group.position.x - fp.mesh.position.x, a.group.position.z - fp.mesh.position.z);
                        if (d <= fp.radius + a.radius) {
                            a.burnTimer = Math.max(a.burnTimer, 3.0);
                            a.polymerCoatTimer = Math.max(a.polymerCoatTimer, 3.0);
                            if (!this._vTmpFP) this._vTmpFP = new THREE.Vector3();
                            const ap = a.group.position;
                            this.damageAlien(a, fp.dmg, this._vTmpFP.set(ap.x, ap.y + 1.2, ap.z), 0xf97316, false, 1.75, gameCtx);
                        }
                    }
                }
                if (fp.life <= 0) {
                    this.scene.remove(fp.mesh);
                    fp.mesh.geometry.dispose();
                    fp.mesh.material.dispose();
                    this.firePools.splice(i, 1);
                }
            }

            // 5. Pooled Shockwaves, Tracers, Particles (Zero-GC Hot Loop)
            for (let i = this.shockwaves.length - 1; i >= 0; i--) {
                const s = this.shockwaves[i];
                s.life -= dt;
                const p = 1 - s.life / s.maxLife;
                s.mesh.scale.setScalar(0.5 + p * s.maxR);
                s.mesh.material.opacity = Math.max(0, (1 - p) * 0.55);
                if (s.life <= 0) {
                    s.mesh.visible = false;
                    this._freeShockwaves.push(s);
                    this.shockwaves.splice(i, 1);
                }
            }

            for (let i = this.tracers.length - 1; i >= 0; i--) {
                const t = this.tracers[i];
                t.life -= dt;
                t.mesh.material.opacity = Math.max(0, t.life / t.maxLife);
                if (t.life <= 0) {
                    t.mesh.visible = false;
                    this._freeTracers.push(t);
                    this.tracers.splice(i, 1);
                }
            }

            for (let i = this.particles.length - 1; i >= 0; i--) {
                const p = this.particles[i];
                p.life -= dt;
                p.vel.y -= 14 * dt;
                p.mesh.position.addScaledVector(p.vel, dt);
                if (p.mesh.position.y < 0.1) {
                    p.mesh.position.y = 0.1;
                    p.vel.y *= -0.35;
                }
                p.mesh.rotation.x += dt * 6;
                p.mesh.rotation.y += dt * 6;
                p.mesh.material.opacity = Math.max(0, p.life / p.maxLife);
                if (p.life <= 0) {
                    p.mesh.visible = false;
                    this._freeParticles.push(p);
                    this.particles.splice(i, 1);
                }
            }

            // 6. Magnetic Loot Pickups
            const now = performance.now() * 0.004;
            const magnetR = armor ? armor.lootMagnetRadius : 3.6;

            for (let i = this.pickups.length - 1; i >= 0; i--) {
                const pk = this.pickups[i];
                if (!pk.isStatic && gameCtx.waveState !== 'INTERMISSION') pk.life -= dt;
                pk.mesh.rotation.y += dt * (pk.type === 'coin' ? 4.2 : 2.6);

                if (pk.vel) {
                    pk.vel.y -= 18 * dt;
                    pk.mesh.position.addScaledVector(pk.vel, dt);
                    const floorY = this.map.getFloorHeightAt(pk.mesh.position.x, pk.mesh.position.z, pk.mesh.position.y) + 0.65;
                    if (pk.mesh.position.y <= floorY) {
                        pk.mesh.position.y = floorY;
                        pk.vel.y *= -0.45;
                        pk.vel.x *= 0.68;
                        pk.vel.z *= 0.68;
                        if (Math.abs(pk.vel.y) < 0.8) {
                            pk.baseY = floorY;
                            pk.vel = null;
                        }
                    }
                } else {
                    pk.mesh.position.y = pk.baseY + Math.sin(now + i) * 0.2;
                }

                const dx = playerPos.x - pk.mesh.position.x;
                const dz = playerPos.z - pk.mesh.position.z;
                const dist = Math.hypot(dx, dz);

                const effMagR = pk.type === 'crystal' ? Math.max(8.5, magnetR + 2.8) : magnetR;
                if (!pk.isStatic && (pk.type === 'coin' || pk.type === 'crystal') && dist < effMagR && dist > 0.1) {
                    const pullSpd = 21.0 * (1 - dist / (effMagR + 1.5)) + 8.0;
                    pk.mesh.position.x += (dx / dist) * pullSpd * dt;
                    pk.mesh.position.z += (dz / dist) * pullSpd * dt;
                }

                if (dist < 2.35 && Math.abs(playerPos.y - pk.mesh.position.y) < 3.5) {
                    gameCtx.onCollectPickup(pk);
                    this.scene.remove(pk.mesh);
                    this.pickups.splice(i, 1);
                } else if (pk.life <= 0) {
                    this.scene.remove(pk.mesh);
                    this.pickups.splice(i, 1);
                }
            }
        }

        _spawnShockwave(pos, maxR, color, life = 0.36) {
            let s = null;
            if (this.shockwaves.length >= this._maxShockwaves) {
                s = this.shockwaves.shift();
            } else if (this._freeShockwaves.length > 0) {
                s = this._freeShockwaves.pop();
            } else {
                const waveMesh = new THREE.Mesh(
                    this._shockGeo,
                    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.62 })
                );
                this.scene.add(waveMesh);
                s = { mesh: waveMesh, maxR, life, maxLife: life };
            }
            s.mesh.visible = true;
            s.mesh.position.copy(pos);
            s.mesh.scale.setScalar(0.5);
            s.mesh.material.color.setHex(color);
            s.mesh.material.opacity = 0.62;
            s.maxR = maxR;
            s.life = life;
            s.maxLife = life;
            this.shockwaves.push(s);
        }

        _spawnTracer(start, end, color, thickness) {
            const dist = start.distanceTo(end);
            if (dist < 0.05) return;
            let t = null;
            if (this.tracers.length >= this._maxTracers) {
                t = this.tracers.shift();
            } else if (this._freeTracers.length > 0) {
                t = this._freeTracers.pop();
            } else {
                const mesh = new THREE.Mesh(
                    this._unitTracerGeo,
                    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92 })
                );
                this.scene.add(mesh);
                t = { mesh, life: 0.085, maxLife: 0.085 };
            }
            t.mesh.visible = true;
            t.mesh.position.lerpVectors(start, end, 0.5);
            t.mesh.lookAt(end);
            t.mesh.scale.set(thickness, thickness, dist);
            t.mesh.material.color.setHex(color);
            t.mesh.material.opacity = 0.92;
            t.life = 0.085;
            t.maxLife = 0.085;
            this.tracers.push(t);
        }

        _spawnParticles(pos, color, count, speed) {
            const effCount = this.particles.length >= this._maxParticles ? Math.min(count, 4) : count;
            for (let i = 0; i < effCount; i++) {
                let p = null;
                if (this.particles.length >= this._maxParticles) {
                    p = this.particles.shift();
                } else if (this._freeParticles.length > 0) {
                    p = this._freeParticles.pop();
                } else {
                    const mesh = new THREE.Mesh(
                        this._particleGeo,
                        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 })
                    );
                    this.scene.add(mesh);
                    p = { mesh, vel: new THREE.Vector3(), life: 0.5, maxLife: 0.62 };
                }
                p.mesh.visible = true;
                p.mesh.position.copy(pos);
                p.mesh.rotation.set(0, 0, 0);
                p.mesh.material.color.setHex(color);
                p.mesh.material.opacity = 1;
                p.vel.set(
                    (Math.random() - 0.5) * 2,
                    Math.random() * 1.4,
                    (Math.random() - 0.5) * 2
                ).normalize().multiplyScalar(speed * (0.4 + Math.random() * 0.8));
                p.life = 0.34 + Math.random() * 0.28;
                p.maxLife = 0.62;
                this.particles.push(p);
            }
        }
    }

    XB.CombatSystem = CombatSystem;
})(window);
