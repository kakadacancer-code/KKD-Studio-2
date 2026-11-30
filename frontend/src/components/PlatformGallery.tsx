import MovieImportBrowser from "./MovieImportBrowser";
import type { SubtitleSegment } from "./SubtitleEditor";

type Project = {
  id: string;
  name: string;
  video: string | null;
  duration: number;
  created_at: string;
  segments?: SubtitleSegment[];
};

type Props = {
  projectId: string | null;
  currentVideo: string | null;
  onImported: (project: Project) => void;
};

export default function PlatformGallery({
  onImported,
}: Props) {
  return <MovieImportBrowser onImported={onImported} />;
}
