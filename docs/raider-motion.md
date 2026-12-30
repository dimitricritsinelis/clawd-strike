# Raider movement

## Motion plan

Use the installed rig, its locked two-hand carry and its measured sole shapes. Keep world speed, aim, hit zones, AI orders and collision under the controller. Stride here means successive contacts of the **same** foot. Cadence counts both feet, so steps per minute equal 120 times speed divided by stride. These targets are adaptations for a loaded character. Lean is forward pitch added at the waist relative to the fitted rest pose, before aiming or braking.

| Move | Travel | Steps/min | Stride | Lean | Contact plan |
| --- | ---: | ---: | ---: | ---: | --- |
| Patrol walk | 1.10 m/s | 97.8 | 1.35 m | 1° | Shallow heel, flat load, rolling toe. Overlap supports around transfer. |
| Run | 3.00 m/s | 180 | 2.00 m | 9° | Short support, heel recovery, then knee drive and extension. |
| Tactical sprint | 3.75 m/s | 200 | 2.25 m | 15° | Faster transfer and a stronger rear push. Shorter support fraction than the run. |
| Running leap, studio only | 3.00 m/s | 180 on approach and exit | 2.00 m on approach | 9°, folding to 24° | Lower over one boot, extend through the rear toe, then lift the opposite knee. Allow 0.50 s in flight, 1.50 m of horizontal travel and about 0.31 m of rise. Catch on the lead foot, flex the hips and knee, then rejoin the run. |

The sprint is the fastest forward pressure order in Bazaar. A track sprinter's speed and stride would displace the model from its controller. Preserve the shorter backwards and lateral contacts and the wider combat walk. Use the existing clip skeleton for recovery. Drive swing from the hip and knee, then transfer authority back to the planted sole. Keep the pelvis and rib cage turning in opposition and cancel most chest tilt at the neck. Start the shoulder load first, carry it through the elbow after about 33 ms, then to the coupled rifle and wrists after another 33 ms. Secondary cloth follows the torso. Never animate a hand away from the fore-end to sell inertia.

Joint design limits are 0–140° knee flexion and 0–145° elbow flexion, with a small bend at reach. Avoid a straight-chain flip and retain the measured hinge. Wrist targets are at most 20° radial and 30° ulnar deviation and 60° flexion or extension from neutral. The rig has a fitted grip pose, so measure relative to the grip frame and distribute roll along the forearm. Measure the planted **contact point**, since the ankle travels even on a perfect toe pivot. Check angular velocity, stance slip, ground clearance and the seam of the solved pose as well as the source clips.

Let the free toe follow the folding shin. Ease the unloaded ankle into resistance from 14° of dorsiflexion, fading that correction as the sole approaches the floor. The landing leg needs more travel. Check the angle between the shin and the boot’s toe axis, allowing up to 30° during an ordinary stride and 34° through the deep loaded leap. This is a rig measurement. [Baggett and Young](https://pubmed.ncbi.nlm.nih.gov/8135911/) measured different ranges with and without weight on the ankle. Shifting the pelvis back over the contact during compression keeps the foot planted without forcing the knee too far forward.

## Biomechanics used

- [Waanders and colleagues, walking parameters at three speeds](https://cdn-links.lww.com/permalink/mss/b/mss_2018_10_29_waanders_18-00543_sdc1.pdf) report about 0.64 m per step for younger adults at 1.1 m/s. [Hamill and Knutzen, linear kinematics](https://downloads.lww.com/wolterskluwer_vitalstream_com/sample-content/9780781791281_Hamill/samples/Hamill_ch08_299-336.pdf) describe the reduction in stance fraction from walking into running and sprinting.
- [Sprint acceleration](https://pubmed.ncbi.nlm.nih.gov/24577864/) involves changes in both step frequency and step length. [Thorax and pelvis kinematics](https://pubmed.ncbi.nlm.nih.gov/28462572/) show how trunk inclination changes with acceleration. Avoid speeding up a single loop at a fixed stride.
- [Axial coordination during walking](https://pubmed.ncbi.nlm.nih.gov/15589189/) and [head stabilization](https://pubmed.ncbi.nlm.nih.gov/15132026/) inform the separate hip, chest and head responses. Keep the sight line readable as the trunk turns.
- [World Athletics long jump analysis](https://worldathletics.org/download/downloadnsa?filename=2fc5df67-49b7-44d4-9a87-baf5778cc585.pdf&urlslug=three-dimensional-kinematic-analysis-of-the-l) describes loading and takeoff. [Horizontal single-leg jumps](https://pubmed.ncbi.nlm.nih.gov/40981494/) inform flexion through landing. Use a modest running bound that can flow into another stride.
- [CDC joint measurements](https://archive.cdc.gov/www_cdc_gov/ncbddd/jointrom/index.html), [Emory wrist measures](https://med.emory.edu/departments/rehabilitation-medicine/_documents/competencies_criteria_manual.pdf#page=172) and [wrist kinesiology](https://webcontent.indianhills.edu/_myhills/courses/PTA121/documents/lu05_lecture_new_2.pdf) inform the limits. The two-frame offsets and kit-specific postures are animation choices.
