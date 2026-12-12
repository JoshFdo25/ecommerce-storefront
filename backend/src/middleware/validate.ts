import { Request, Response, NextFunction } from 'express';
import { ZodSchema, ZodError } from 'zod';

export const validateRequest = (schema: ZodSchema) => {
    return (req: Request, res: Response, next: NextFunction) => {
        try {
            const parsedBody = schema.parse(req.body);
            // Replace request body with stripped and validated payload
            req.body = parsedBody;
            next();
        } catch (error) {
            if (error instanceof ZodError) {
                const issues = (error as any).issues || (error as any).errors || [];
                const firstMsg = issues[0]?.message || 'Invalid request data';
                return res.status(400).json({
                    error: firstMsg,
                    details: issues
                });
            }
            return res.status(500).json({ error: 'Internal Server Error' });
        }
    };
};

export const validateQuery = (schema: ZodSchema) => {
    return (req: Request, res: Response, next: NextFunction) => {
        try {
            const parsedQuery = schema.parse(req.query);
            Object.keys(req.query).forEach(key => delete req.query[key as keyof typeof req.query]);
            Object.assign(req.query, parsedQuery);
            next();
        } catch (error) {
            if (error instanceof ZodError) {
                const issues = (error as any).issues || (error as any).errors || [];
                const firstMsg = issues[0]?.message || 'Invalid query parameters';
                return res.status(400).json({
                    error: firstMsg,
                    details: issues
                });
            }
            console.error("validateQuery error:", error);
            return res.status(500).json({ error: 'Internal Server Error from validateQuery', details: error instanceof Error ? error.message : String(error) });
        }
    };
};
