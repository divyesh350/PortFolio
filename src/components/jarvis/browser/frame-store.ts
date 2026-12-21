import { createStore } from "zustand/vanilla";

// Scope each image stream to its mounted workspace. Never persist browser content.
export function createFrameStore() {
  return createStore<{
    image: string | null;
    setImage: (image: string | null) => void;
  }>()((set, get) => ({
    image: null,
    setImage(image) {
      if (get().image !== image) set({ image });
    },
  }));
}
