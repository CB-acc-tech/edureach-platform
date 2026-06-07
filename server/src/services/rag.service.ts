import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import {
  ChatGoogleGenerativeAI,
  GoogleGenerativeAIEmbeddings,
} from "@langchain/google-genai";
import { MongoDBAtlasVectorSearch } from "@langchain/mongodb";
import { TextLoader } from "@langchain/classic/document_loaders/fs/text";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";

// --- MongoDB Native Client (for LangChain vector operations) ---
// ---- __dirname for ESM ----
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---- MongoDB native client ----
let mongoClient: MongoClient | null = null;
let knowledgeChunksCache: string[] | null = null;

const getMongoClient = async (): Promise<MongoClient> => {
  if (!mongoClient) {
    mongoClient = new MongoClient(process.env.MONGODB_URI || "");
    await mongoClient.connect();
  }
  return mongoClient;
};

// ---- Google GenAI Embeddings ----
// gemini-embedding-001 → default 3072 dimensions (FREE, same API key as Gemini chat)
const getEmbeddings = () => {
  if (!process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is not set in .env!");
  }
  return new GoogleGenerativeAIEmbeddings({
    apiKey: process.env.GOOGLE_API_KEY,
    model: "gemini-embedding-001",
  });
};

// ---- Vector Store ----
const getVectorStore = async () => {
  const client = await getMongoClient();
  const collection = client.db("edureach_db").collection("knowledge_docs");

  return new MongoDBAtlasVectorSearch(getEmbeddings(), {
    collection: collection as any,
    indexName: "edureach_vector_index",
    textKey: "text",
    embeddingKey: "embedding",
  });
};

const formatRetrievedContext = (
  retrievedDocs: Array<{ pageContent: string; metadata?: Record<string, unknown> }>,
) => {
  return retrievedDocs
    .map((doc, index) => {
      const source = typeof doc.metadata?.source === "string" ? doc.metadata.source : "knowledge-base";
      return `[${index + 1}] Source: ${source}\n${doc.pageContent}`;
    })
    .join("\n\n");
};

const loadKnowledgeChunks = async (): Promise<string[]> => {
  if (knowledgeChunksCache) {
    return knowledgeChunksCache;
  }

  const filePath = path.join(__dirname, "../../knowledge-base/edureach-knowledge.txt");
  const loader = new TextLoader(filePath);
  const docs = await loader.load();

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
  });

  const chunks = await splitter.splitDocuments(docs);
  knowledgeChunksCache = chunks.map((chunk) => chunk.pageContent);
  return knowledgeChunksCache;
};

const keywordScore = (chunk: string, question: string): number => {
  const questionTerms = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 2);

  if (questionTerms.length === 0) {
    return 0;
  }

  const normalizedChunk = chunk.toLowerCase();
  let score = 0;

  for (const term of questionTerms) {
    if (normalizedChunk.includes(term)) {
      score += 1;
    }
  }

  return score;
};

const getLocalContext = async (question: string): Promise<string> => {
  const chunks = await loadKnowledgeChunks();
  const rankedChunks = chunks
    .map((chunk) => ({ chunk, score: keywordScore(chunk, question) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 4);

  return rankedChunks.map(({ chunk }, index) => `[${index + 1}] ${chunk}`).join("\n\n");
};

// --- Initialize Knowledge Base ---
// ============================================
// A) INDEXING — runs ONCE at server startup
// ============================================
export const initializeKnowledgeBase = async (): Promise<void> => {
  const client = await getMongoClient();
  const collection = client.db("edureach_db").collection("knowledge_docs");

  // Check if docs exist WITH valid (non-empty) embeddings
  const docWithEmbedding = await collection.findOne({
    embedding: { $exists: true, $not: { $size: 0 } },
  });

  if (docWithEmbedding) {
    const count = await collection.countDocuments();
    console.log(` Knowledge base ready (${count} chunks with embeddings)`);
    return;
  }

  console.log(" Indexing knowledge base...");

  // Verify API key FIRST with a test embedding
  const embeddings = getEmbeddings();
  try {
    const testResult = await embeddings.embedQuery("test");
    console.log(` API key OK — embedding dimensions: ${testResult.length}`);
  } catch (error: any) {
    console.error(" Embedding test failed!");
    console.error("   Error:", error.message || error);
    console.error("   Get key from: https://aistudio.google.com/apikey");
    throw error;
  }

  // LOAD
  const filePath = path.join(__dirname, "../../knowledge-base/edureach-knowledge.txt");
  const loader = new TextLoader(filePath);
  const docs = await loader.load();
  if (docs.length === 0) {
    throw new Error("No documents found in knowledge base file");
  }
  const totalCharacters = docs.reduce((sum, doc) => sum + doc.pageContent.length, 0);
  console.log(`    Loaded ${totalCharacters} characters`);

  // SPLIT
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
  });
  const allSplits = await splitter.splitDocuments(docs);
  console.log(`    Split into ${allSplits.length} chunks`);

  // EMBED + STORE
  const vectorStore = new MongoDBAtlasVectorSearch(embeddings, {
    collection: collection as any,
    indexName: "edureach_vector_index",
    textKey: "text",
    embeddingKey: "embedding",
  });

  await vectorStore.addDocuments(allSplits);

  // VERIFY
  const verifyDoc = await collection.findOne({
    embedding: { $exists: true, $not: { $size: 0 } },
  });

  if (verifyDoc && Array.isArray(verifyDoc.embedding) && verifyDoc.embedding.length > 0) {
    console.log(`    ${allSplits.length} chunks stored (${verifyDoc.embedding.length}D embeddings)`);
    console.log(`     IMPORTANT: Create Atlas Vector Search index with numDimensions: ${verifyDoc.embedding.length}`);
  } else {
    await collection.deleteMany({});
    throw new Error(" Embeddings are empty! Google API returned no vectors.");
  }
};

// --- Get RAG Response ---
export const getRAGResponse = async (question: string): Promise<string> => {
  try {
    const vectorStore = await getVectorStore();
    let retrievedDocs = await vectorStore.similaritySearch(question, 4);

    if (retrievedDocs.length === 0) {
      console.log(` RAG search returned 0 documents for: ${question}`);
      const localContext = await getLocalContext(question);

      if (!localContext) {
        return "I don't have that information right now. Click Talk to Us to speak with a counselor.";
      }

      const localModel = new ChatGoogleGenerativeAI({
        model: "gemini-2.5-flash",
        temperature: 0.2,
      });

      const localPrompt = [
        "You are EduReach Bot, a helpful AI counselor for EduReach College, Hyderabad.",
        "Answer only using the context below.",
        "If the answer is not explicitly supported by the context, reply exactly with:",
        "I don't have that information right now. Click Talk to Us to speak with a counselor.",
        "Keep the answer concise, accurate, and user-friendly.",
        "Do not mention the context or knowledge base in the final answer.",
        "",
        "Context:",
        localContext,
        "",
        `Question: ${question}`,
        "Answer:",
      ].join("\n");

      const localResult = await localModel.invoke(localPrompt);
      return typeof localResult.content === "string"
        ? localResult.content.trim()
        : JSON.stringify(localResult.content);
    }

    console.log(` RAG search returned ${retrievedDocs.length} documents for: ${question}`);

    const context = formatRetrievedContext(retrievedDocs);

    const model = new ChatGoogleGenerativeAI({
      model: "gemini-2.5-flash",
      temperature: 0.2,
    });

    const prompt = [
      "You are EduReach Bot, a helpful AI counselor for EduReach College, Hyderabad.",
      "Answer only using the context below.",
      "If the answer is not explicitly supported by the context, reply exactly with:",
      "I don't have that information right now. Click Talk to Us to speak with a counselor.",
      "Keep the answer concise, accurate, and user-friendly.",
      "Do not mention the context or knowledge base in the final answer.",
      "",
      "Context:",
      context,
      "",
      `Question: ${question}`,
      "Answer:",
    ].join("\n");

    const result = await model.invoke(prompt);
    return typeof result.content === "string"
      ? result.content.trim()
      : JSON.stringify(result.content);
  } catch (error) {
    console.error(" RAG Agent Error:", error);
    return "I'm having trouble right now. Please try again or click 'Talk to Us'.";
  }
};

