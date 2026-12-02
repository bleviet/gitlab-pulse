# **Glossary**

Definitions of key architectural patterns and terms used in Insights for GitLab.

## **Medallion Architecture**

**Reference:** [Databricks Glossary: Medallion Architecture](https://www.databricks.com/glossary/medallion-architecture)

The **Medallion Architecture** is a data design pattern used to logically organize data in a lakehouse, with the goal of incrementally and progressively improving the structure and quality of data as it flows through each layer of the architecture (from Bronze ⇒ Silver ⇒ Gold).

### **Implementation in Insights for GitLab**

Insights for GitLab uses the vocabulary of the pattern loosely. It has no data lake: each instance keeps one SQLite file, and the analytics layer is computed when the dashboard is built.

| Medallion Layer | Insights for GitLab Layer | Where | Purpose |
| :--- | :--- | :--- | :--- |
| **Silver (Cleansed)** | **Layer 1** | `data/insights.db` (`issues`, `milestones`, `labels`, `projects`) | **Standardized Mirror:** Issues, milestones, and labels as synced from GitLab, one row per issue, with the sync cursor per project. The schema is fixed, but business logic is not yet applied. |
| **Gold (Curated)** | **Layer 2** | Dashboard payload built by `InsightsEngine` | **Analytics Ready:** Business rules, label mappings, and computed metrics (for example cycle time and staleness) are applied on read to the stored issues. The result is cached in memory and consumed by the dashboard (Layer 3). |

There is no Bronze layer: the raw JSON audit copy of the GitLab API responses that the earlier Python implementation kept in `data/raw/` was dropped.

---
