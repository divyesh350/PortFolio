export interface ScenePose {
  x: number;
  y: number;
  s: number;
  ry: number;
  op: number;
  g: number;
}

export interface SceneState extends ScenePose {
  flash: number;
}
