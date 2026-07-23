export interface ChatPayload {
  prompt: string;
  selection: string | null;
  file_path: string | null;
  file_content: string | null;
  language: string | null;
  open_files: string[];
  truncated: boolean;
}
