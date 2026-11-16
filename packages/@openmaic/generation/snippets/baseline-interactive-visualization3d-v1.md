## Baseline 3D visualization design

Make the adopted spatial objects and relationships understandable from viewpoints a flat slide cannot provide. Build the actual meshes and relevant object dictionary with readable instructional labels; preserve the supplied identities, spatial relations and any disclosed scale simplification.

- Light every important object clearly using ambient, hemisphere and directional or local illumination as appropriate. Avoid a pure-black invisible scene; ambient illumination should be at least 0.4 for the instructional objects.
- Frame the relevant object group with a useful camera position, target and clipping range. Use OrbitControls and accessible zoom buttons when camera manipulation serves the adopted task; keep touch controls reachable and away from important evidence.
- Size the renderer from its real container and update the camera aspect and projection on resize. Use sensible geometry complexity for mobile devices, and show the existing WebGL error/retry path if rendering cannot start.
- When animation belongs to the task, use requestAnimationFrame with coherent pause/play and adopted speed control; a reset restores the scene, controls and task evidence at the correct scope. Keep a stable view when no animation is needed.
- Keep the self-hosted Three.js import map and the existing message listener using event.data.type with target/state/content. Do not introduce the incompatible action/payload or elementId protocol. Preserve the host's ready/complete/reset lifecycle and actual learner responses.
