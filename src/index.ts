#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// ============================================================================
// Configuration
// ============================================================================

const PANGRAM_API_URL = "https://text-extended.api.pangramlabs.com";
const MIN_WORD_COUNT = 50;
const API_KEY = process.env.PANGRAM_API_KEY;

// ============================================================================
// Types
// ============================================================================

interface PangramWindow {
  text: string;
  ai_likelihood: number;
  label: string;
  confidence: string;
  start_index: number;
  end_index: number;
  word_count: number;
}

interface PangramResponse {
  text: string;
  avg_ai_likelihood: number;
  max_ai_likelihood: number;
  prediction: string;
  prediction_short: string;
  headline: string;
  windows: PangramWindow[];
  fraction_human: number;
  fraction_ai: number;
  fraction_mixed: number;
  version: string;
}

// ============================================================================
// API Client
// ============================================================================

async function checkAIContent(text: string): Promise<PangramResponse> {
  if (!API_KEY) {
    throw new Error(
      "PANGRAM_API_KEY environment variable is not set. " +
      "Get your API key from https://pangram.com → Dashboard → API"
    );
  }

  const wordCount = text.trim().split(/\s+/).length;
  if (wordCount < MIN_WORD_COUNT) {
    throw new Error(
      `Text must contain at least ${MIN_WORD_COUNT} words for accurate detection. ` +
      `Your text has ${wordCount} words.`
    );
  }

  const response = await fetch(PANGRAM_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
    },
    body: JSON.stringify({
      text: text.trim(),
      dashboard: false,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    if (response.status === 401) {
      throw new Error("Invalid API key. Check your PANGRAM_API_KEY.");
    }
    if (response.status === 429) {
      throw new Error("Rate limit exceeded. Please wait before trying again.");
    }
    throw new Error(`Pangram API error (${response.status}): ${errorText}`);
  }

  return response.json() as Promise<PangramResponse>;
}

// ============================================================================
// Formatting Helpers
// ============================================================================

function formatPercentage(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function getVerdict(prediction: string): string {
  const p = prediction.toLowerCase();
  if (p.includes("human")) return "✅ PRIMARY AUTHOR";
  if (p.includes("mixed")) return "⚠️ MIXED AUTHORSHIP";
  return "🔍 AI-ASSISTED";
}

function formatMarkdownResult(result: PangramResponse): string {
  const lines: string[] = [
    "# Attribution Analysis Report",
    "",
    `## Assessment: ${getVerdict(result.prediction)}`,
    "",
    `**${result.headline}** - ${result.prediction}`,
    "",
    "## Attribution Metrics",
    "",
    `| Metric | Value |`,
    `|--------|-------|`,
    `| Average AI Attribution | ${formatPercentage(result.avg_ai_likelihood)} |`,
    `| Maximum AI Attribution | ${formatPercentage(result.max_ai_likelihood)} |`,
    `| Primary Author Content | ${formatPercentage(result.fraction_human)} |`,
    `| AI-Assisted Content | ${formatPercentage(result.fraction_ai)} |`,
    `| Mixed Attribution | ${formatPercentage(result.fraction_mixed)} |`,
    "",
  ];

  // Add segment analysis if available
  if (result.windows && result.windows.length > 0) {
    lines.push("## Segment Attribution Analysis", "");
    
    for (const window of result.windows) {
      const emoji = window.label === "Human" ? "✅" : window.label === "Mixed" ? "⚠️" : "🔍";
      lines.push(
        `### ${emoji} ${window.label} (${formatPercentage(window.ai_likelihood)} AI attribution)`,
        "",
        `> ${window.text.substring(0, 200)}${window.text.length > 200 ? "..." : ""}`,
        "",
        `*Confidence: ${window.confidence} | Words: ${window.word_count}*`,
        ""
      );
    }
  }

  // Add editorial notes based on score
  lines.push("## Editorial Notes", "");
  
  if (result.avg_ai_likelihood < 0.3) {
    lines.push("✅ **Ready for review.** Content shows primary authorship patterns.");
  } else if (result.avg_ai_likelihood < 0.6) {
    lines.push(
      "⚠️ **Mixed attribution detected.** Consider for editorial review:",
      "- Verify voice consistency across sections",
      "- Review segments with higher AI attribution",
      "- Ensure content aligns with author's typical style"
    );
  } else {
    lines.push(
      "🔍 **Significant AI assistance detected.** Editorial recommendations:",
      "- Review for transparency disclosure requirements",
      "- Verify alignment with publication guidelines",
      "- Consider attribution labeling per style guide"
    );
  }

  return lines.join("\n");
}

// ============================================================================
// MCP Server Setup
// ============================================================================

const server = new McpServer({
  name: "pangram-mcp-editorial-tools",
  version: "1.0.0",
});

// Input schema for the detection tool
const DetectAIInputSchema = z.object({
  text: z
    .string()
    .min(1, "Text cannot be empty")
    .describe("The text content to analyze for AI detection. Minimum 50 words required."),
  response_format: z
    .enum(["markdown", "json"])
    .default("markdown")
    .describe("Output format: 'markdown' for human-readable or 'json' for structured data"),
}).strict();

type DetectAIInput = z.infer<typeof DetectAIInputSchema>;

// Register the main attribution audit tool
server.registerTool(
  "pangram_attribution_audit",
  {
    title: "Attribution Audit",
    description: `Analyze text for AI attribution using Pangram's attribution analysis API.

This tool provides transparency analysis for AI-assisted content, supporting editorial review 
and quality assurance workflows. It identifies authorship patterns and provides segment-level 
attribution breakdowns.

Analysis includes:
- Overall authorship assessment
- Average and maximum AI attribution scores
- Breakdown of authorship patterns by segment
- Segment-by-segment attribution analysis with confidence levels

Args:
  - text (string): The content to analyze. Must be at least 50 words for accurate analysis.
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  - Markdown: Formatted transparency report with authorship assessment and segment analysis
  - JSON: Structured data with all attribution metrics

Use cases:
  - Editorial review before publication
  - Transparency audits for AI-assisted content
  - Quality assurance for professional writing workflows
  - Attribution documentation for compliance requirements

Requires: PANGRAM_API_KEY environment variable to be set`,
    inputSchema: DetectAIInputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  async (params: DetectAIInput) => {
    try {
      const result = await checkAIContent(params.text);

      if (params.response_format === "json") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      // Default to markdown
      return {
        content: [
          {
            type: "text",
            text: formatMarkdownResult(result),
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error occurred";
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error: ${message}`,
          },
        ],
      };
    }
  }
);

// Quick check tool - returns just the score
const QuickCheckInputSchema = z.object({
  text: z
    .string()
    .min(1, "Text cannot be empty")
    .describe("The text content to analyze. Minimum 50 words required."),
}).strict();

type QuickCheckInput = z.infer<typeof QuickCheckInputSchema>;

server.registerTool(
  "pangram_quick_snapshot",
  {
    title: "Quick Attribution Snapshot",
    description: `Get a quick attribution snapshot for editorial review.

Returns essential metrics for fast iteration during the writing and editing process.
Use this for rapid checks when detailed segment analysis isn't needed.

Args:
  - text (string): The content to analyze. Must be at least 50 words.

Returns:
  A brief summary with:
  - Authorship indicator
  - Attribution percentage
  - Review status

Example: "Quick snapshot for this paragraph" → "✅ PRIMARY AUTHOR - 12.3% AI attribution"`,
    inputSchema: QuickCheckInputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  async (params: QuickCheckInput) => {
    try {
      const result = await checkAIContent(params.text);
      const score = result.avg_ai_likelihood;
      const verdict = getVerdict(result.prediction);
      const status = score < 0.3 ? "Ready for review" : score < 0.6 ? "Editorial review suggested" : "Review recommended";

      return {
        content: [
          {
            type: "text",
            text: `${verdict} — ${formatPercentage(score)} AI attribution — ${status}`,
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error occurred";
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error: ${message}`,
          },
        ],
      };
    }
  }
);

// ============================================================================
// Start Server
// ============================================================================

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Pangram Editorial Tools MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
