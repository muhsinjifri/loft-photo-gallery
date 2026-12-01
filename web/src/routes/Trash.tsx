import { GalleryView } from "./GalleryView";

export function Trash() {
  return (
    <GalleryView
      filter={{ trash: true, scope: "mine" }}
      title="Trash"
      subtitle="deleted after 30 days"
      emptyKind="trash"
      emptyTitle="nothing in the trash"
      emptySub="deleted photos rest here for 30 days."
      hideUpload
    />
  );
}
