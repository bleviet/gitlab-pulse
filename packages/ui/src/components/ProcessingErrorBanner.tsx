import { TriangleAlert } from "lucide-react";
import type { ProcessingError } from "../lib/types";

interface ProcessingErrorBannerProps {
  errors: ProcessingError[];
}

/** Says which projects are missing from the dashboard because their rules could not be applied. */
export function ProcessingErrorBanner({ errors }: ProcessingErrorBannerProps) {
  return (
    <div className="processing-banner" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <div className="processing-banner-text">
        <strong>
          {errors.length === 1
            ? "1 project is missing from the dashboard."
            : `${errors.length} projects are missing from the dashboard.`}
        </strong>{" "}
        Its rules could not be applied. Fix the rules in edit mode to bring it back.
        <ul>
          {errors.map((error) => (
            <li key={error.project_id}>
              Project #{error.project_id}: {error.message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
