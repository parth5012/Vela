/**
 * Types for Liquid AI Decision Models (`d1.2`, `d1.2-ultra`, and on-device `d1-*`).
 * Mirrors `POST /decisions/v1/systemone` and `GET /decisions/v1/models`.
 */

export type LiquidDecisionCloudModelId = 'd1.2' | 'd1.2-ultra' | (string & {});

export type LiquidQuestionType =
  | 'noul'
  | 'choice'
  | 'score'
  | 'text'
  | 'number'
  | 'date'
  | 'spans'
  | 'box'
  | 'boxes';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface NoulQuestion {
  type: 'noul';
  instructions?: string | JsonValue | null;
  criteria?: {
    true?: string | JsonValue;
    false?: string | JsonValue;
  };
}

export interface ChoiceQuestion {
  type: 'choice';
  instructions?: string | JsonValue | null;
  criteria: Record<string, string | JsonValue | null>;
  multiple?: boolean;
}

export interface ScoreQuestion {
  type: 'score';
  instructions?: string | JsonValue | null;
  criteria: string[];
}

export interface TextQuestion {
  type: 'text';
  instructions: string;
}

export interface NumberQuestion {
  type: 'number';
  instructions: string;
  unit?: string;
  range?: [number, number];
  step?: number;
}

export interface DateQuestion {
  type: 'date';
  instructions: string;
}

export interface SpansQuestion {
  type: 'spans';
  instructions: string;
  max?: number;
}

export interface BoxQuestion {
  type: 'box';
  instructions: string;
}

export interface BoxesQuestion {
  type: 'boxes';
  instructions: string;
  max?: number;
}

export type LiquidQuestion =
  | NoulQuestion
  | ChoiceQuestion
  | ScoreQuestion
  | TextQuestion
  | NumberQuestion
  | DateQuestion
  | SpansQuestion
  | BoxQuestion
  | BoxesQuestion;

export interface BoundingBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SpanItem {
  text: string;
  span: [number, number] | null;
  found: number;
}

export interface BoxItem {
  box: BoundingBox;
  found: number;
  confidence: number;
}

export interface NoulAnswer {
  type: 'noul';
  noul: number;
}

export interface ChoiceAnswer {
  type: 'choice';
  choice?: string;
  choices?: string[];
  probabilities: Record<string, number>;
  confidence?: number;
}

export interface ScoreAnswer {
  type: 'score';
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
  legend?: Record<string, string>;
}

export interface TextAnswer {
  type: 'text';
  text: string | null;
  span: [number, number] | null;
  found: number;
  path?: string;
}

export interface NumberAnswer {
  type: 'number';
  number: number | null;
  unit?: string | null;
  text?: string | null;
  span?: [number, number] | null;
  found?: number;
  interval?: [number, number];
  path?: string;
}

export interface DateAnswer {
  type: 'date';
  date: string | null;
  text: string | null;
  span: [number, number] | null;
  found: number;
  path?: string;
}

export interface SpansAnswer {
  type: 'spans';
  spans: SpanItem[];
  count: number;
  at_least: boolean;
  presence: number[];
}

export interface BoxAnswer {
  type: 'box';
  box: BoundingBox | null;
  found: number;
  confidence: number;
}

export interface BoxesAnswer {
  type: 'boxes';
  boxes: BoxItem[];
  count: number;
  at_least: boolean;
  presence: number[];
}

export type LiquidAnswer =
  | NoulAnswer
  | ChoiceAnswer
  | ScoreAnswer
  | TextAnswer
  | NumberAnswer
  | DateAnswer
  | SpansAnswer
  | BoxAnswer
  | BoxesAnswer;

export type LiquidMediaInput =
  | string
  | {
      content_type: string;
      base64: string;
    };

export interface LiquidMediaSpec {
  width?: number;
  height?: number;
  durationSeconds?: number;
}

export type LiquidStatePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface LiquidSystemOneRequest {
  model: string;
  state?: string | Record<string, JsonValue> | LiquidStatePart[] | null;
  images?: LiquidMediaInput[];
  audio?: LiquidMediaInput[];
  questions: Record<string, LiquidQuestion>;
}

export interface LiquidDecisionUsage {
  input_tokens: number;
  output_tokens: number;
  cost?: number | null;
}

export interface LiquidDecisionResponse {
  model: string;
  answers: Record<string, LiquidAnswer>;
  usage: LiquidDecisionUsage;
}

export interface LiquidDecisionModelInfo {
  name: string;
  description?: string;
  release_date?: string;
  input_modalities?: string[];
}

export interface LiquidDecisionCostEstimate {
  model: string;
  estimatedTextTokens: number;
  estimatedImageTokens: number;
  estimatedAudioTokens: number;
  estimatedTotalTokens: number;
  estimatedCostUsd: number;
  payloadBytes: number;
  isLargeInput: boolean;
  warnings: string[];
}

export interface LiquidDecisionToolEnvelope {
  ok: true;
  executionId?: string;
  mode: 'cloud' | 'local';
  model: string;
  estimate: LiquidDecisionCostEstimate;
  questions: Record<string, LiquidQuestion>;
  stateSummary?: string;
  response: LiquidDecisionResponse;
  executedAt: string;
}

export interface LiquidDecisionErrorEnvelope {
  ok: false;
  error: string;
  blockedByConsent?: boolean;
  errorType?: string;
}

export type LiquidDecisionParsedEnvelope =
  | LiquidDecisionToolEnvelope
  | LiquidDecisionErrorEnvelope;
