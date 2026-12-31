import { expect, test } from "@playwright/test";
import type { Bone, Vector3 as ThreeVector3 } from "three";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { advanceRuntime, buildRuntimeUrl, readRuntimeState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

test("Blender raider plants feet and animates independent clones", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/enemy-raider-test", (route) => route.fulfill({
    contentType: "text/html", body: "<html><body></body></html>",
  }));
  await page.goto("/enemy-raider-test");
  const result = await page.evaluate(async () => {
    const visualUrl = "/src/runtime/enemies/EnemyVisual.ts";
    const threeUrl = "/node_modules/.vite/deps/three.js";
    const loaderUrl = "/node_modules/three/examples/jsm/loaders/GLTFLoader.js";
    const surfaceUrl = "/src/runtime/sim/TraversalSurfaceResolver.ts";
    const { EnemyVisual, preloadEnemyVisualAssets } = await import(visualUrl);
    const { Scene, Vector3, Quaternion } = await import(threeUrl);
    const { GLTFLoader } = await import(loaderUrl);
    const { TraversalSurfaceResolver } = await import(surfaceUrl);
    const scene = new Scene();
    const loader = new GLTFLoader();
    await preloadEnemyVisualAssets();
    const first = new EnemyVisual("First", scene, loader);
    const second = new EnemyVisual("Second", scene, loader);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const root = scene.children[0];
    const otherRoot = scene.children[1];
    const left = root.getObjectByName("Foot_L");
    const right = root.getObjectByName("Foot_R");
    if (!left || !right) throw new Error("Candidate failed to load skinned feet");
    const point = (bone: any) => bone.getWorldPosition(new Vector3()).toArray();
    first.update(0,0,0,0,true,1/60,true);
    // Match the renderer's world/bind-matrix update before sampling skinned vertices.
    root.updateMatrixWorld(true);
    const legLengths = ["R","L"].map(side=>{
      const hip=root.getObjectByName("Thigh_"+side).getWorldPosition(new Vector3());
      const knee=root.getObjectByName("Shin_"+side).getWorldPosition(new Vector3());
      const ankle=root.getObjectByName("Foot_"+side).getWorldPosition(new Vector3());
      return [hip.distanceTo(knee),knee.distanceTo(ankle)];
    });
    const standingHipHeight=root.getObjectByName("Thigh_R").getWorldPosition(new Vector3()).y;
    const legSamples=["Raider_High","Raider_Low"].flatMap(name=>{
      const mesh=root.getObjectByName(name);
      mesh.skeleton.update();
      const positions=mesh.geometry.getAttribute("position");
      const indices=mesh.geometry.getAttribute("skinIndex");
      const weights=mesh.geometry.getAttribute("skinWeight");
      const samples=[];
      for(let i=0;i<positions.count;i++) {
        if(positions.getY(i)<0 || positions.getY(i)>.64)continue;
        let rightWeight=0;
        for(let component=0;component<4;component++) {
          if(mesh.skeleton.bones[indices.getComponent(i,component)].name.endsWith("_R"))rightWeight+=weights.getComponent(i,component);
        }
        const foot=rightWeight>.5?right:left;
        const local=mesh.getVertexPosition(i,new Vector3()).applyMatrix4(mesh.matrixWorld)
          .applyMatrix4(foot.matrixWorld.clone().invert());
        samples.push({mesh,index:i,foot,local,boot:positions.getY(i)<=.24});
      }
      return samples;
    });
    const bootSamples=legSamples.filter(sample=>sample.boot);
    let bootDeformation=0;
    let bootWorst: unknown=null;
    const measureBoots=()=>{
      root.updateMatrixWorld(true);
      for(const sample of bootSamples) {
        sample.mesh.skeleton.update();
        const local=sample.mesh.getVertexPosition(sample.index,new Vector3()).applyMatrix4(sample.mesh.matrixWorld)
          .applyMatrix4(sample.foot.matrixWorld.clone().invert());
        const deviation=local.distanceTo(sample.local);
        if(deviation>bootDeformation) {
          bootDeformation=deviation;
          bootWorst={mesh:sample.mesh.name,index:sample.index,foot:sample.foot.name};
        }
      }
    };
    let strafeBootClearance=Infinity;
    let strafeLegClearance=Infinity;
    const measureStrafeClearance=()=>{
      root.updateMatrixWorld(true);
      for(const name of ["Raider_High","Raider_Low"]) {
        const mesh=root.getObjectByName(name);
        mesh.skeleton.update();
        let bootLeft=-Infinity,bootRight=Infinity,legLeft=-Infinity,legRight=Infinity;
        for(const sample of legSamples) {
          if(sample.mesh!==mesh)continue;
          const x=mesh.getVertexPosition(sample.index,new Vector3()).applyMatrix4(mesh.matrixWorld).x;
          if(sample.foot===right) {
            legRight=Math.min(legRight,x);
            if(sample.boot)bootRight=Math.min(bootRight,x);
          } else {
            legLeft=Math.max(legLeft,x);
            if(sample.boot)bootLeft=Math.max(bootLeft,x);
          }
        }
        strafeBootClearance=Math.min(strafeBootClearance,bootRight-bootLeft);
        strafeLegClearance=Math.min(strafeLegClearance,legRight-legLeft);
      }
    };
    const feet = () => Array.from(first.animation.legs, (leg: any) => ({
      contactHeight: leg.contactHeight as number,
      planted: leg.planted as boolean,
      rollingPlant: leg.rollingPlant as boolean,
      plantPivot: leg.plantPivot.toArray() as number[],
      position: leg.foot.getWorldPosition(new Vector3()).toArray() as number[],
      rotation: leg.foot.getWorldQuaternion(new Quaternion()).toArray() as number[],
    }));
    let plantedSamples = 0, rollingPlantSamples = 0, plantedGroundError = 0, plantedFrameDrift = 0, transitionFrameTravel = 0;
    const measurePlant = (previous: ReturnType<typeof feet>, current: ReturnType<typeof feet>, slopeX: number, slopeZ: number) => {
      for (let leg = 0; leg < 2; leg++) {
        const before = previous[leg]!, after = current[leg]!;
        const p = after.position;
        if (after.planted) {
          plantedSamples++;
          plantedGroundError = Math.max(plantedGroundError, Math.abs(p[1]! - slopeX * p[0]! - slopeZ * p[2]! - after.contactHeight));
        }
        if (before.planted && after.planted && before.rollingPlant === after.rollingPlant) {
          // A rolling ankle moves around its heel/toe support. Compare the same
          // sole point in both poses, rather than requiring a stationary ankle.
          const previousSupport = new Vector3().fromArray(before.position);
          const currentSupport = new Vector3().fromArray(after.position);
          if (after.rollingPlant) {
            rollingPlantSamples++;
            previousSupport.add(new Vector3().fromArray(after.plantPivot).applyQuaternion(new Quaternion().fromArray(before.rotation)));
            currentSupport.add(new Vector3().fromArray(after.plantPivot).applyQuaternion(new Quaternion().fromArray(after.rotation)));
          }
          plantedFrameDrift = Math.max(plantedFrameDrift, Math.hypot(currentSupport.x - previousSupport.x, currentSupport.z - previousSupport.z));
        }
      }
    };
    second.update(3,0,0,0,true,1/60,true);
    const otherRest = point(otherRoot.getObjectByName("Foot_R"));
    const frames: { left: number[]; right: number[]; rightPlanted: boolean }[] = [];
    let previousFeet = feet();
    for (let frame = 1; frame <= 90; frame++) {
      first.update(0,0,-frame*1.1/60,0,true,1/60,true);
      const currentFeet = feet();
      if (frame > 30) measurePlant(previousFeet, currentFeet, 0, 0);
      previousFeet = currentFeet;
      frames.push({left:point(left),right:point(right),rightPlanted:first.animation.legs.find((leg:any)=>leg.foot===right).planted});
      if(frame%10===0)measureBoots();
    }
    const otherAfter = point(otherRoot.getObjectByName("Foot_R"));
    const frozen = point(right);
    first.update(0,0,-90*1.1/60,0,true,0,true);
    const paused = point(right);
    const socket = root.getObjectByName("MuzzleSocket");
    const beforeFire = point(socket);
    first.triggerShotFx();
    first.update(0,0,-90*1.1/60,0,true,1/60,true);
    const afterFire = point(socket);
    const chest=root.getObjectByName("Chest");
    const torsoStart=chest.quaternion.toArray();
    for(let frame=0;frame<180;frame++) {
      if(frame%10===0)first.triggerShotFx();
      first.update(0,0,-90*1.1/60,0,true,1/60,true);
    }
    for(let frame=0;frame<90;frame++)first.update(0,0,-90*1.1/60,0,true,1/60,true);
    const torsoSettled=chest.quaternion.toArray();
    first.update(0,0,-90*1.1/60,0,true,1/60,true,undefined,30);
    const farLod = {high:root.getObjectByName("Raider_High").visible,low:root.getObjectByName("Raider_Low").visible};
    first.reset();
    first.update(0,0,0,0,true,1/60,true);
    const reset = point(right);
    const ramp = new TraversalSurfaceResolver([{id:"ramp",zoneId:"test",kind:"ramp",rect:{x:-4,y:-4,w:8,h:8},axis:"y",startElevationM:.8,endElevationM:0}]);
    const rampSamples = [];
    for (let frame=1; frame<=60; frame++) {
      const z=-frame*1.1/60;
      first.update(0,.4-z*.1,z,0,true,1/60,true,ramp);
      rampSamples.push([point(left),point(right)]);
      if(frame%10===0)measureBoots();
    }
    const slopeRotations=[];
    for(let frame=0;frame<180;frame++) {
      first.update(0,.51,-1.1,0,true,1/60,true,ramp);
      if(frame>120)slopeRotations.push(right.getWorldQuaternion(chest.quaternion.clone()).toArray());
    }
    let runLegLengthError=0;
    let legLengthWorst:unknown=null;
    let passingHipHeight=Infinity;
    let passingHipSamples=0;
    const torsoMotion=[];
    for(const speed of [1.1,3]) for(const [dx,dz] of [[0,-1],[0,1],[-1,0],[1,0]]) {
      const torsoHeights:number[]=[];
      const torsoRotations:any[]=[];
      first.reset();
      first.update(0,0,0,0,true,1/60,true);
      for(let frame=1;frame<=90;frame++) {
        first.update(dx!*frame*speed/60,0,dz!*frame*speed/60,0,true,1/60,true);
        for(const side of ["R","L"]) {
          const hip=root.getObjectByName("Thigh_"+side).getWorldPosition(new Vector3());
          const knee=root.getObjectByName("Shin_"+side).getWorldPosition(new Vector3());
          const ankle=root.getObjectByName("Foot_"+side).getWorldPosition(new Vector3());
          const phase=first.animation.motion.phase % .5;
          // Passing is halfway through contact. Running releases the foot
          // earlier, so sampling walk phase .25 would measure push-off instead.
          const passingPhase=.25+((dx ? .135 : dz! < 0 ? .16 : .175)-.25)*first.animation.runBlend;
          if(frame>30 && Math.abs(phase-passingPhase)<.03) {
            passingHipHeight=Math.min(passingHipHeight,hip.y);
            passingHipSamples++;
          }
          const lengthError=Math.max(Math.abs(hip.distanceTo(knee)-.475),Math.abs(knee.distanceTo(ankle)-.43));
          if(lengthError>runLegLengthError) {
            runLegLengthError=lengthError;
            legLengthWorst={speed,dx,dz,frame,side,upper:hip.distanceTo(knee),lower:knee.distanceTo(ankle)};
          }
        }
        if(frame>30) {
          torsoHeights.push(chest.getWorldPosition(new Vector3()).y);
          torsoRotations.push(chest.getWorldQuaternion(chest.quaternion.clone()));
        }
        if(frame%15===0)measureBoots();
        if(dx && frame%3===0)measureStrafeClearance();
      }
      torsoMotion.push({speed,dx,dz,rise:Math.max(...torsoHeights)-Math.min(...torsoHeights),
        rotation:Math.max(...torsoRotations.map(q=>q.angleTo(torsoRotations[0])))});
    }

    // Measure rendered landing positions for each foot, not the phase formula:
    // faster animation alone must not pass as a longer step.
    const strides: { speed: number; dx: number; dz: number; legs: { count: number; mean: number }[] }[] = [];
    const forwardGaits: {speed:number; minPelvis:number; maxPelvis:number; soleClearance:number; footRotation:number}[] = [];
    for (const [dx, dz] of [[0,-1],[0,1],[-1,0],[1,0],
      [-Math.SQRT1_2,-Math.SQRT1_2],[Math.SQRT1_2,-Math.SQRT1_2],
      [-Math.SQRT1_2,Math.SQRT1_2],[Math.SQRT1_2,Math.SQRT1_2]]) {
      for (const speed of [1.1, 1.9, 3]) {
        first.reset();
        first.update(0,0,0,0,true,1/60,true);
        let previous = feet();
        const lastPlants: (number[] | null)[] = [null, null];
        const distances: number[][] = [[], []];
        let minPelvis=Infinity,maxPelvis=-Infinity,soleClearance=Infinity,footRotation=0;
        const footRotations:any[]=[];
        for (let frame = 1; frame <= 420; frame++) {
          first.update(dx!*frame*speed/60,0,dz!*frame*speed/60,0,true,1/60,true);
          const current = feet();
          if(dx===0 && dz===-1 && frame>60) {
            root.updateMatrixWorld(true);
            const pelvisHeight=root.getObjectByName("Pelvis").getWorldPosition(new Vector3()).y;
            minPelvis=Math.min(minPelvis,pelvisHeight);
            maxPelvis=Math.max(maxPelvis,pelvisHeight);
            const rotation=right.getWorldQuaternion(chest.quaternion.clone());
            if(footRotations.length)footRotation=Math.max(footRotation,rotation.angleTo(footRotations[0]));
            else footRotations.push(rotation);
            for(const name of ["Raider_High","Raider_Low"])root.getObjectByName(name).skeleton.update();
            for(const sample of bootSamples) {
              const position=sample.mesh.getVertexPosition(sample.index,new Vector3()).applyMatrix4(sample.mesh.matrixWorld);
              soleClearance=Math.min(soleClearance,position.y);
            }
          }
          for (let leg = 0; leg < 2; leg++) {
            if (frame > 60 && current[leg]!.planted && !previous[leg]!.planted) {
              const landing = current[leg]!.position;
              const last = lastPlants[leg];
              if (last) distances[leg]!.push(Math.hypot(landing[0]!-last[0]!,landing[2]!-last[2]!));
              lastPlants[leg] = landing;
            }
          }
          previous = current;
        }
        if(dx===0 && dz===-1)forwardGaits.push({speed,minPelvis,maxPelvis,soleClearance,footRotation});
        strides.push({speed,dx:dx!,dz:dz!,legs:distances.map(values=>({
          count:values.length,mean:values.reduce((sum,value)=>sum+value,0)/values.length,
        }))});
      }
    }
    for (const axis of ["x", "y"] as const) for (const slope of [-.15, .15]) {
      const slopeX = axis === "x" ? slope : 0, slopeZ = axis === "y" ? slope : 0;
      const surface = new TraversalSurfaceResolver([{
        id: "plant-reach", zoneId: "test", kind: "ramp", rect: { x: -100, y: -100, w: 200, h: 200 },
        axis, startElevationM: -100 * slope, endElevationM: 100 * slope,
      }]);
      for (const [dx, dz] of [[0, -1.1], [0, 1.1], [-1.1, 0], [1.1, 0], [0, -3], [3, 0]]) {
        first.reset();
        first.update(0, 0, 0, 0, true, 1 / 60, true, surface);
        let previous = feet();
        for (let frame = 1; frame <= 180; frame++) {
          const x = dx! * frame / 60, z = dz! * frame / 60;
          first.update(x, slopeX * x + slopeZ * z, z, 0, true, 1 / 60, true, surface);
          const current = feet();
          if (frame > 60) measurePlant(previous, current, slopeX, slopeZ);
          previous = current;
        }
      }
    }
    for (const [dx, dz, yawRate] of [[0, 1.1, 0], [1.1, 0, 0], [0, -1.1, Math.PI]]) {
      first.reset();
      first.update(0, 0, 0, 0, true, 1 / 60, true);
      let x = 0, z = 0, yaw = 0, previous = feet();
      for (let frame = 0; frame < 150; frame++) {
        x += (frame < 90 ? 0 : dx!) / 60;
        z += (frame < 90 ? -1.1 : dz!) / 60;
        if (frame >= 90) yaw += yawRate! / 60;
        first.update(x, 0, z, yaw, true, 1 / 60, true);
        const current = feet();
        if (frame >= 90) {
          measurePlant(previous, current, 0, 0);
          for (let leg = 0; leg < 2; leg++) transitionFrameTravel = Math.max(transitionFrameTravel,
            Math.hypot(...current[leg]!.position.map((value: number, axis: number) => value - previous[leg]!.position[axis]!)));
        }
        previous = current;
      }
    }
    // Reproduce the five-metre stop with the same acceleration and collision
    // as the game. Check physical contact even if the solver drops its flag.
    const enemyUrl = "/src/runtime/enemies/EnemyController.ts";
    const worldUrl = "/src/runtime/sim/collision/WorldColliders.ts";
    const { EnemyController, resolveEnemyTierProfile } = await import(enemyUrl);
    const { WorldColliders } = await import(worldUrl);
    const world = new WorldColliders([
      { id: "floor", kind: "floor_slab", min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 } },
    ], { x: -20, y: -20, w: 40, h: 40 });
    const runner = new EnemyController("runner", "runner", 0, 0, 1);
    const directive = {
      role: "rifler", state: "PRESSURE", tier: 2, tierProfile: resolveEnemyTierProfile(2),
      assignedNodeId: null, targetNodeId: null, movePoint: { x: 0, z: -5 }, holdPoint: null,
      focusPoint: null, peekOffsetM: 0, allowFire: false, aggressive: false,
      hasDirectSight: false, directiveAgeS: 0, debugReason: "stop and pivot",
    };
    first.reset();
    for (let frame = 1; frame <= 94; frame++) {
      runner.step(1 / 60, directive, [], world, [], () => {});
      const p = runner.getPosition();
      first.update(p.x, p.y, p.z, runner.getYaw(), true, 1 / 60, true);
    }
    const stop = runner.getPosition();
    const boots = (groundY = stop.y) => feet().map((foot, i) => {
      const rotation = new Quaternion().fromArray(foot.rotation);
      const ankle = new Vector3().fromArray(foot.position);
      const point = new Vector3();
      const contact = new Vector3();
      let pivot: ThreeVector3 | null = null;
      let gap = Infinity;
      for (const sole of first.animation.legs[i].solePoints as ThreeVector3[]) {
        point.copy(sole).applyQuaternion(rotation).add(ankle);
        if (point.y - groundY < gap) {
          gap = point.y - groundY;
          pivot = sole;
          contact.copy(point);
        }
      }
      const knee = first.animation.legs[i].shin.getWorldPosition(new Vector3());
      return { ankle, gap, rotation, knee, pivot, contact };
    });
    let prior = boots();
    const settle = { drift: 0, kneeTravel: 0, unsupported: 0, turnSteps: 0, idleLift: 0, stopSteps: 0 };
    for (let frame = 1; frame <= 300; frame++) {
      const yaw = Math.max(0, Math.min(30, frame - 45)) * Math.PI / 60;
      first.update(stop.x, stop.y, stop.z, yaw, true, 1 / 60, true);
      const current = boots();
      const landed = first.consumeFootstep();
      if (landed && frame <= 45) settle.stopSteps++;
      if (landed && frame > 45 && frame <= 120) settle.turnSteps++;
      if (current.every((foot: {gap: number}) => foot.gap > .004)) settle.unsupported++;
      for (let leg = 0; leg < 2; leg++) {
        const a = prior[leg]!, b = current[leg]!;
        settle.kneeTravel = Math.max(settle.kneeTravel, a.knee.distanceTo(b.knee));
        if (a.gap < .004 && b.gap < .004) {
          settle.drift = Math.max(settle.drift, a.ankle.distanceTo(b.ankle), .15 * a.rotation.angleTo(b.rotation));
        }
        if (frame > 120) settle.idleLift = Math.max(settle.idleLift, b.gap);
      }
      prior = current;
    }
    // A dropped lock used to hide a 25 cm slide during a real peek. Follow
    // the same rigid sole vertex for as long as it touches the ground,
    // independently of the animation's own planted flag.
    const peeks = [];
    const player = { id: "player", team: "player", health: 100, aimHeightM: 1.5, position: { x: 0, y: 0, z: -10 } };
    const anchor = { x: 0, z: 0 };
    const peek = { ...directive, state: "PEEK", movePoint: anchor, holdPoint: anchor, focusPoint: player.position,
      peekOffsetM: .8, hasDirectSight: true };
    for (const hz of [30, 60, 120]) {
      first.reset();
      const actor = new EnemyController("runner", "runner", 0, 0, 1);
      const contacts: (ReturnType<typeof boots>[number] | null)[] = [null, null];
      let minX = Infinity, maxX = -Infinity, drift = 0, samples = 0;
      for (let i = 0; i < 4 * hz; i++) {
        actor.step(1 / hz, peek, [player], world, [], () => {});
        const p = actor.getPosition();
        first.update(p.x, p.y, p.z, actor.getYaw(), true, 1 / hz, true);
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        boots(p.y).forEach((boot, leg) => {
          const start = contacts[leg];
          if (boot.gap > .001) contacts[leg] = null;
          else if (!start || start.pivot !== boot.pivot) contacts[leg] = boot;
          else {
            samples++;
            drift = Math.max(drift, Math.hypot(boot.contact.x - start.contact.x, boot.contact.z - start.contact.z));
          }
        });
      }
      peeks.push({ hz, travel: maxX - minX, drift, samples });
    }
    let unsupportedWalkFrames = 0;
    for (const [vx, vz] of [[1.1, 0], [-1.1, 0], [0, -1.1], [0, 1.1]] as const) {
      first.reset();
      for (let i = 0; i < 360; i++) {
        first.update(vx * i / 60, 0, vz * i / 60, 0, true, 1 / 60, true);
        if (i >= 60 && boots(0).every(boot => boot.gap > .004)) unsupportedWalkFrames++;
      }
    }
    first.reset();
    first.update(0, .4, 0, 0, true, 1/60, true, ramp);
    const rifle = root.getObjectByName("Raider_Rifle");
    const otherGun = otherRoot.getObjectByName("Raider_Rifle");
    const body = root.getObjectByName("Raider_High");
    const grip = rifle.position.clone();
    first.startDeathFade({ dirX: 0, dirZ: 1, headshot: true });
    first.updateDeathFade(.8);
    const shadow = point(root.getObjectByName("Raider_ContactShadow"));
    const gunVertices = rifle.geometry.getAttribute("position");
    let rifleGap = Infinity;
    for (let i = 0; i < gunVertices.count; i++) {
      const v = rifle.localToWorld(new Vector3().fromBufferAttribute(gunVertices, i));
      rifleGap = Math.min(rifleGap, v.y - (.4 - v.z * .1));
    }
    first.updateDeathFade(.4);
    const resting = root.visible && body.material.opacity === 1 && rifle.material.opacity === 1;
    // The articulated body now rests until 3.12 s. Sample the middle of
    // the 3.12–3.65 s fade, then advance beyond the end of the fade.
    first.updateDeathFade(1.8);
    const held = root.visible && body.material.opacity === 1 && rifle.material.opacity === 1;
    first.updateDeathFade(.38);
    const fade = [body.material.opacity, rifle.material.opacity, otherGun.material.opacity];
    const hidden = first.updateDeathFade(.3) && !root.visible;
    first.reset();
    const death = { held, rifleGap, shadowGap: shadow[1] - (.4 - shadow[2] * .1), resting, fade, hidden,
      restored: root.visible && rifle.position.distanceTo(grip) < .001
        && body.material.opacity === 1 && rifle.material.opacity === 1 && !rifle.material.transparent };
    first.dispose(scene);
    second.update(3,0,-.1,0,true,1/60,true);
    const survivor = point(otherRoot.getObjectByName("Foot_R"));
    second.dispose(scene);
    // Cache hits resolve asynchronously too: disposal before resolution must
    // never add a model back to a detached/disposed instance.
    const pending = new EnemyVisual("Disposed",scene,loader);
    const pendingRoot=scene.children[0];
    pending.dispose(scene);
    await new Promise((resolve)=>setTimeout(resolve,0));
    const attachedAfterDispose=!!pendingRoot.getObjectByName("RaiderRig");
    return {death,peeks,unsupportedWalkFrames,settle,forwardGaits,strides,legLengthWorst,torsoMotion,plantedSamples,rollingPlantSamples,plantedGroundError,plantedFrameDrift,transitionFrameTravel,frames,legLengths,standingHipHeight,bootSampleCount:bootSamples.length,bootDeformation,bootWorst,runLegLengthError,passingHipHeight,passingHipSamples,strafeBootClearance,strafeLegClearance,otherRest,otherAfter,frozen,paused,beforeFire,afterFire,torsoStart,torsoSettled,slopeRotations,farLod,reset,rampSamples,survivor,attachedAfterDispose,remaining:scene.children.length};
  });
  expect(Math.abs(result.death.rifleGap)).toBeLessThan(.02);
  expect(result.death.shadowGap).toBeCloseTo(.006, 4);
  expect(result.death.resting).toBe(true);
  expect(result.death.held).toBe(true);
  expect(result.death.fade[0]).toBeGreaterThan(.2);
  expect(result.death.fade[0]).toBeLessThan(.8);
  expect(result.death.fade[1]).toBe(result.death.fade[0]);
  expect(result.death.fade[2]).toBe(1);
  expect(result.death.hidden && result.death.restored).toBe(true);
  for (const peek of result.peeks) {
    expect(peek.travel, JSON.stringify(peek)).toBeGreaterThan(1.5);
    expect(peek.samples, JSON.stringify(peek)).toBeGreaterThan(peek.hz);
    expect(peek.drift, JSON.stringify(peek)).toBeLessThan(.005);
  }
  expect(result.unsupportedWalkFrames).toBe(0);
  expect(result.settle.drift).toBeLessThan(.003);
  expect(result.settle.kneeTravel).toBeLessThan(.08);
  expect(result.settle.unsupported).toBe(0);
  expect(result.settle.stopSteps).toBe(1);
  expect(result.settle.turnSteps).toBeGreaterThanOrEqual(2);
  expect(result.settle.idleLift).toBeLessThan(.003);
  for(const gait of result.forwardGaits) {
    expect(gait.minPelvis,JSON.stringify(gait)).toBeGreaterThanOrEqual(.967);
    expect(gait.maxPelvis,JSON.stringify(gait)).toBeGreaterThan(1.012);
    expect(gait.soleClearance,JSON.stringify(gait)).toBeGreaterThanOrEqual(-.003);
    expect(gait.footRotation,JSON.stringify(gait)).toBeGreaterThan(.1);
  }
  for(const leg of result.strides[0]!.legs)expect(leg.mean).toBeCloseTo(1.35,1);
  for (let direction = 0; direction < result.strides.length; direction += 3) {
    const gaits = result.strides.slice(direction, direction + 3);
    for (let leg = 0; leg < 2; leg++) {
      for (const gait of gaits) expect(gait.legs[leg]!.count, JSON.stringify(gait)).toBeGreaterThanOrEqual(3);
      expect(gaits[1]!.legs[leg]!.mean, JSON.stringify(gaits)).toBeGreaterThan(gaits[0]!.legs[leg]!.mean * 1.2);
      expect(gaits[2]!.legs[leg]!.mean, JSON.stringify(gaits)).toBeGreaterThan(gaits[1]!.legs[leg]!.mean * 1.2);
    }
  }
  for(const gait of result.torsoMotion) {
    expect(gait.rise,JSON.stringify(gait)).toBeGreaterThan(.008);
    expect(gait.rotation,JSON.stringify(gait)).toBeGreaterThan(.025);
    expect(gait.rise,JSON.stringify(gait)).toBeLessThan(.12);
    expect(gait.rotation,JSON.stringify(gait)).toBeLessThan(.15);
  }
  expect(result.plantedSamples).toBeGreaterThan(1000);
  expect(result.rollingPlantSamples).toBeGreaterThan(100);
  expect(result.plantedGroundError).toBeLessThan(.003);
  expect(result.plantedFrameDrift).toBeLessThan(.003);
  // Catch the original 55 cm reversal teleport without confusing this bound
  // with an artistic quality assessment.
  expect(result.transitionFrameTravel).toBeLessThan(.14);
  expect(result.otherAfter).toEqual(result.otherRest);
  expect(result.standingHipHeight).toBeGreaterThan(1.005);
  expect(result.standingHipHeight).toBeLessThan(1.02);
  expect(result.bootSampleCount).toBeGreaterThan(100);
  expect(result.bootDeformation,JSON.stringify(result.bootWorst)).toBeLessThan(.001);
  // At passing, the supporting leg should extend under the hip instead of
  // carrying the low contact pose through the whole gait (the squat walk).
  expect(result.passingHipSamples).toBeGreaterThan(20);
  expect(result.passingHipHeight).toBeGreaterThan(.97);
  expect(result.runLegLengthError,JSON.stringify(result.legLengthWorst)).toBeLessThan(.001);
  expect(result.strafeBootClearance).toBeGreaterThan(.01);
  expect(result.strafeLegClearance).toBeGreaterThan(.01);
  expect(Math.abs(result.legLengths[0]![0]!-result.legLengths[1]![0]!)).toBeLessThan(.001);
  expect(Math.abs(result.legLengths[0]![1]!-result.legLengths[1]![1]!)).toBeLessThan(.001);
  expect(result.paused).toEqual(result.frozen);
  expect(result.afterFire).not.toEqual(result.beforeFire);
  expect(result.afterFire[1]).toBeGreaterThan(result.beforeFire[1]!);
  const quaternionAngle=(a:number[],b:number[])=>2*Math.acos(Math.min(1,Math.abs(a.reduce((sum,v,i)=>sum+v*b[i]!,0))));
  expect(quaternionAngle(result.torsoStart,result.torsoSettled)).toBeLessThan(.04);
  expect(Math.max(...result.slopeRotations.map(q=>quaternionAngle(q,result.slopeRotations[0]!)))).toBeLessThan(.01);
  expect(result.farLod).toEqual({high:false,low:true});
  // Initial forward stance contributes to the shared support-point drift check.
  const planted=result.frames.slice(31).filter((frame,index)=>frame.rightPlanted && result.frames[index+30]!.rightPlanted);
  expect(planted.length).toBeGreaterThan(10);
  expect(Math.max(...result.frames.map(frame=>frame.left[1]!))).toBeGreaterThan(.19);
  expect(Math.min(...result.frames.map(frame=>frame.right[1]!))).toBeGreaterThan(.115);
  const rampClearances=result.rampSamples.flatMap((feet)=>feet.map(p=>p[1]!-(.4-p[2]!*.1)));
  expect(Math.min(...rampClearances)).toBeGreaterThan(.11);
  expect(Math.min(...rampClearances)).toBeLessThan(.15);
  expect(result.reset[2]).toBeGreaterThan(-.5);
  expect(result.survivor.every(Number.isFinite)).toBe(true);
  expect(result.attachedAfterDispose).toBe(false);
  expect(result.remaining).toBe(0);
  expect(errors).toEqual([]);
});

test("the live game loads the raider and keeps ten active raiders", async ({ page }, testInfo) => {
  const errors: string[]=[];
  page.on("pageerror",error=>errors.push(error.message));
  const requests: string[]=[];
  page.on("request",request=>{if(request.url().includes("enemy_raider"))requests.push(request.url());});
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart:"human",agentName:"RaiderReview",extraSearchParams:{debug:1,god:1,vm:0},
  }), {waitUntil:"domcontentloaded"});
  await waitForRuntimeReady(page,{routeId:"raider-game"});
  await advanceRuntime(page,1000);
  const initial=await readRuntimeState(page);
  const target=initial.bots.enemies.find((enemy:any)=>enemy.health>0);
  expect(target).toBeTruthy();
  await page.evaluate((enemy:any)=>{
    window.__debug_set_player_pose?.({x:enemy.position.x,y:enemy.position.y,z:enemy.position.z-4,yawDeg:180});
  },target);
  await advanceRuntime(page,3000);
  const state=await readRuntimeState(page);
  const perf=await page.evaluate(()=>window.__debug_render_perf?.());
  const output=path.resolve("../../artifacts/raider-review");
  await mkdir(output,{recursive:true});
  await page.screenshot({path:path.join(output,"in-game.png")});
  await writeFile(path.join(output,"in-game.json"),JSON.stringify({state,perf,requests,errors},null,2));
  expect(requests.some(url=>url.includes("enemy_raider_next/raider.glb"))).toBe(true);
  expect(state.bots.aliveCount).toBe(10);
  expect(JSON.stringify(perf)).toContain("Raider_High");
  expect(errors).toEqual([]);
});

test("raider bind knees match the mesh and boots face forward at both LODs", async ({ page }) => {
  await page.route("**/raider-anatomy-test", route => route.fulfill({
    contentType: "text/html", body: "<html><body></body></html>",
  }));
  await page.goto("/raider-anatomy-test");
  const samples = await page.evaluate(async () => {
    const loaderUrl = '/node_modules/three/examples/jsm/loaders/GLTFLoader.js';
    const threeUrl = '/node_modules/.vite/deps/three.js';
    const { GLTFLoader } = await import(loaderUrl);
    const { Vector3 } = await import(threeUrl);
    const gltf = await new GLTFLoader().loadAsync('/assets/models/characters/enemy_raider_next/raider.glb');
    const results = [];
    const quantile = (values: number[], fraction: number) => {
      values.sort((a,b)=>a-b);
      const position = (values.length-1)*fraction;
      const low = Math.floor(position), blend = position-low;
      return values[low]!*(1-blend)+values[Math.ceil(position)]!*blend;
    };
    for (const name of ['Raider_High','Raider_Low']) {
      const mesh = gltf.scene.getObjectByName(name);
      const positions = mesh.geometry.getAttribute('position');
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      for (const side of ['R','L']) {
        const kneeIndex = mesh.skeleton.bones.findIndex((bone: Bone)=>bone.name==='Shin_'+side);
        const footIndex = mesh.skeleton.bones.findIndex((bone: Bone)=>bone.name==='Foot_'+side);
        const knee = new Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[kneeIndex].clone().invert());
        const foot = new Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[footIndex].clone().invert());
        const slice: ThreeVector3[] = [], sole = [], points = [], sideWeights = [];
        for (let vertex=0;vertex<positions.count;vertex++) {
          let legWeight=0, footWeight=0;
          for(let component=0;component<4;component++) {
            const boneIndex=indices.getComponent(vertex,component);
            const weight=weights.getComponent(vertex,component);
            if(mesh.skeleton.bones[boneIndex].name.endsWith('_'+side))legWeight+=weight;
            if(boneIndex===footIndex)footWeight+=weight;
          }
          const point=new Vector3().fromBufferAttribute(positions,vertex).applyMatrix4(mesh.bindMatrix);
          points.push(point);sideWeights.push(legWeight);
          if(footWeight>.99 && point.y<foot.y-.02)sole.push(point);
        }
        // Intersect the triangle surface, so sparse distant-LOD vertices cannot
        // bias the result toward one side of the joint. Sample by edge length.
        const triangles=mesh.geometry.index;
        for(let triangle=0;triangle<(triangles?.count??positions.count);triangle+=3) {
          const corners=[0,1,2].map(corner=>triangles?triangles.getX(triangle+corner):triangle+corner);
          const intersections=[];
          for(let edge=0;edge<3;edge++) {
            const a=corners[edge],b=corners[(edge+1)%3];
            if((points[a].y-knee.y)*(points[b].y-knee.y)>=0)continue;
            const alpha=(knee.y-points[a].y)/(points[b].y-points[a].y);
            if(sideWeights[a]!*(1-alpha)+sideWeights[b]!*alpha<.99)continue;
            intersections.push(points[a].clone().lerp(points[b],alpha));
          }
          if(intersections.length!==2)continue;
          const steps=Math.max(1,Math.ceil(intersections[0].distanceTo(intersections[1])/.005));
          for(let step=0;step<steps;step++)slice.push(intersections[0].clone().lerp(intersections[1],(step+.5)/steps));
        }
        const center=(axis: 'x' | 'z')=>(quantile(slice.map(p=>p[axis]),.05)+quantile(slice.map(p=>p[axis]),.95))/2;
        const kneeOffset=Math.hypot(center('x')-knee.x,center('z')-knee.z);
        const meanX=sole.reduce((sum,p)=>sum+p.x,0)/sole.length;
        const meanZ=sole.reduce((sum,p)=>sum+p.z,0)/sole.length;
        let xx=0,xz=0,zz=0;
        for(const point of sole) {
          const x=point.x-meanX,z=point.z-meanZ;
          xx+=x*x;xz+=x*z;zz+=z*z;
        }
        // The long sole axis must follow the authored +X forward direction.
        // PCA ignores toe/heel sign, which is sufficient to catch ankle yaw.
        const soleHeadingDegrees=Math.abs(.5*Math.atan2(2*xz,xx-zz)*180/Math.PI);
        results.push({mesh:name,side,kneeSamples:slice.length,soleVertices:sole.length,kneeOffset,soleHeadingDegrees});
      }
    }
    return results;
  });
  expect(samples).toHaveLength(4);
  for (const sample of samples) {
    const label = JSON.stringify(sample);
    expect(sample.kneeSamples, label).toBeGreaterThan(100);
    expect(sample.soleVertices, label).toBeGreaterThan(30);
    expect.soft(sample.kneeOffset, label).toBeLessThan(.03);
    expect.soft(sample.soleHeadingDegrees, label).toBeLessThan(15);
  }
});


test("raider GLB embeds the reviewed material maps", async () => {
  const glb = await readFile(path.resolve("public/assets/models/characters/enemy_raider_next/raider.glb"));
  const exportsDir = path.resolve("../../assets/source/enemy-raider/exports");
  const jsonLength = glb.readUInt32LE(12);
  const document = JSON.parse(glb.subarray(20, 20 + jsonLength).toString());
  const binaryStart = 28 + jsonLength;
  const material = document.materials.find((entry: any) => entry.name === "Raider_WeatheredKhaki_PBR");
  for (const [texture, filename] of [
    [material.pbrMetallicRoughness.baseColorTexture, "raider-albedo.jpg"],
    [material.normalTexture, "raider-normal.jpg"],
    [material.pbrMetallicRoughness.metallicRoughnessTexture, "raider-orm.png"],
  ] as const) {
    const image = document.images[document.textures[texture.index].source];
    const view = document.bufferViews[image.bufferView];
    const start = binaryStart + (view.byteOffset ?? 0);
    const exported = glb.subarray(start, start + view.byteLength);
    const reviewed = await readFile(path.join(exportsDir, filename));
    // Imported packed images used to silently export the unedited donor bytes.
    expect(exported.equals(reviewed), filename).toBe(true);
  }
});


test("live raiders maintain body separation while hunting the player", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "RaiderCollisionReview",
    extraSearchParams: { qa: 1, floorRes: "1k", debug: 1, god: 1, vm: 0, seed: 412805685 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "raider-collision" });
  const initial = await readRuntimeState(page);
  const target = initial.bots.enemies.find((enemy: any) => enemy.health > 0);
  expect(target).toBeTruthy();
  await page.evaluate((enemy: any) => {
    window.__debug_set_player_pose?.({ x: enemy.position.x, y: enemy.position.y, z: enemy.position.z - 4, yawDeg: 180 });
  }, target);
  const samples = await page.evaluate(async () => {
    let minimumDistance = Infinity, closePairs = 0;
    for (let frame = 0; frame < 600; frame++) {
      await window.advanceTime?.(100);
      const state = JSON.parse(window.render_game_to_text!());
      const enemies = state.bots.enemies.filter((enemy: any) => enemy.health > 0);
      for (let i = 0; i < enemies.length; i++) for (let j = i + 1; j < enemies.length; j++) {
        const a = enemies[i].position, b = enemies[j].position;
        if (Math.abs(a.y - b.y) >= 1.8) continue;
        const distance = Math.hypot(a.x - b.x, a.z - b.z);
        minimumDistance = Math.min(minimumDistance, distance);
        if (distance < 0.8) closePairs++;
      }
    }
    await window.__qa_render_frame?.();
    return { minimumDistance, closePairs };
  });
  const output = path.resolve("../../artifacts/raider-review");
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, "in-game-collision.png") });
  await writeFile(path.join(output, "in-game-collision.json"), JSON.stringify({ samples, errors, state: await readRuntimeState(page) }, null, 2));
  // Match the existing world solver and overlap recovery contact tolerance.
  expect(samples.minimumDistance).toBeGreaterThanOrEqual(0.6 - 0.0001);
  expect(samples.closePairs).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("the live magazine exchange keeps one rifle draw and a fatal hit leaves the well empty", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/magazine-check", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/magazine-check");
  const result = await page.evaluate(async () => {
    const visualUrl = "/src/runtime/enemies/EnemyVisual.ts";
    const threeUrl = "/node_modules/.vite/deps/three.js";
    const loaderUrl = "/node_modules/three/examples/jsm/loaders/GLTFLoader.js";
    const { EnemyVisual, preloadEnemyVisualAssets } = await import(visualUrl);
    const { Scene, PerspectiveCamera, WebGLRenderer, Vector3 } = await import(threeUrl);
    const { GLTFLoader } = await import(loaderUrl);
    const scene = new Scene(), renderer = new WebGLRenderer(), camera = new PerspectiveCamera(45, 1, .05, 20);
    camera.position.set(-2, 1.3, -1.6);
    camera.lookAt(0, 1.2, -.4);
    renderer.setSize(280, 280);
    await preloadEnemyVisualAssets();
    const actor = new EnemyVisual("Hawk", scene, new GLTFLoader());
    await new Promise(resolve => setTimeout(resolve, 0));
    const rifle = scene.getObjectByName("Raider_Rifle");
    const reports = [];
    for (const squad of ["raiders", "british", "brazilian"]) {
      actor.reset();
      actor.setSquad(squad);
      const original = rifle.geometry;
      const read = () => {
        renderer.render(scene, camera);
        return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
          textures: renderer.info.memory.textures, programs: renderer.info.programs.length };
      };
      const tick = (i: number) => actor.update(0, 0, 0, 0, true, 1/60, true, undefined, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0, reloadPhase: i / 120 });
      for (let i = 0; i <= 34; i++) tick(i);
      const idle = read();
      for (let i = 35; i <= 60; i++) tick(i);
      const open = read(), empty = rifle.userData.magazineOut;
      const { geometry } = rifle;
      const vertex = () => new Vector3().fromBufferAttribute(geometry.attributes.position, geometry.index.getX(0))
        .applyMatrix4(rifle.matrixWorld);
      const spent = vertex();
      actor.startDeathFade();
      actor.updateDeathFade(.05);
      read();
      const dropping = vertex().y < spent.y;
      actor.updateDeathFade(.9);
      read();
      const settled = geometry.drawRange.count;
      const retained = rifle.geometry === geometry && rifle.userData.magazineOut;
      actor.reset();
      reports.push({ squad, idle, open, empty, dropping, retained, settled, restored: rifle.geometry === original });
    }
    actor.dispose(scene);
    renderer.dispose();
    return reports;
  });
  for (const row of result) {
    expect(row.open.calls).toBe(row.idle.calls);
    expect(row.open.triangles - row.idle.triangles).toBe(row.squad === "british" ? 136 : -2);
    expect(row.open.textures).toBe(row.idle.textures);
    expect(row.open.programs).toBe(row.idle.programs);
    expect(row.empty && row.dropping && row.retained && row.restored).toBe(true);
    expect(row.settled / 3).toBe(row.squad === "british" ? 2556 : 3186);
  }
  expect(errors).toEqual([]);
});
