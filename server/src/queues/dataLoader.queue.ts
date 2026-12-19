
import { Queue } from "bullmq";
import { redisConnection } from "../config/redis.js";

export const DATA_LOADER_QUEUE = "data-loader";

export const dataLoaderQueue = new Queue(DATA_LOADER_QUEUE, {
  connection: {
    ...redisConnection,
    maxRetriesPerRequest: 1,
  },
});
