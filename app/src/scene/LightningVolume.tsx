import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry } from "three";
import { useSimStore } from "../state";
import { capsuleOutline } from "../lighting/lightningSurface";

/**
 * Wireframe of the capsule bolts crawl over, fitted inside the volume's
 * width, height and depth.
 * Nested the same way as the arches: flip, then mesh, then cloud.
 */
export function LightningVolumeGuide() {
  const volume = useSimStore((s) => s.lightning.volume);
  const mesh = useSimStore((s) => s.mesh);
  const cloud = useSimStore((s) => s.cloud);
  const flipUpDown = useSimStore((s) => s.mapping.flipUpDown);
  const flipLeftRight = useSimStore((s) => s.mapping.flipLeftRight);
  const edges = useMemo(() => {
    const geometry = new BufferGeometry();
    const outline = capsuleOutline({
      rx: Math.max(1e-3, volume.size[0] * 0.5),
      ry: Math.max(1e-3, volume.size[1] * 0.5),
      rz: Math.max(1e-3, volume.size[2] * 0.5),
    });
    geometry.setAttribute("position", new BufferAttribute(outline, 3));
    return geometry;
  }, [volume.size[0], volume.size[1], volume.size[2]]);
  useEffect(() => {
    return () => edges.dispose();
  }, [edges]);

  if (!volume.visible) return null;

  return (
    <group
      position={[cloud.offsetX, cloud.offsetY, cloud.offsetZ]}
      rotation={[
        (cloud.rotationXDeg * Math.PI) / 180,
        (cloud.rotationYDeg * Math.PI) / 180,
        0,
      ]}
    >
      <group
        position={[0, mesh.offsetY, 0]}
        rotation={[
          (mesh.tiltDeg * Math.PI) / 180,
          (mesh.yawDeg * Math.PI) / 180,
          0,
        ]}
        scale={mesh.scale}
      >
        <group scale={[flipLeftRight ? -1 : 1, flipUpDown ? -1 : 1, 1]}>
          <group position={volume.center}>
            <lineSegments geometry={edges}>
              <lineBasicMaterial color="#f5d76e" />
            </lineSegments>
          </group>
        </group>
      </group>
    </group>
  );
}
