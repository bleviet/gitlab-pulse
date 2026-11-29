/** `.env` loading shared by the server and the command line tools. */

/** Like python-dotenv's `load_dotenv()`: a `.env` file never overrides the environment. */
export function loadDotenv(path?: string): void {
  try {
    process.loadEnvFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
