import rateLimit from "express-rate-limit";

const passThrough = () => true;

export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100000,
  skip: passThrough,
  standardHeaders: true,
  legacyHeaders: false,
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100000,
  skip: passThrough,
  skipSuccessfulRequests: true,
});

export const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100000,
  skip: passThrough,
});

export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100000,
  skip: passThrough,
  skipFailedRequests: true,
});

export const adminLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100000,
  skip: passThrough,
});