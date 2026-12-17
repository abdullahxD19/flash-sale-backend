export class ProductNotFoundError extends Error {
    constructor(productId: number) {
        super(`Product ${productId} not found`);
        this.name = "ProductNotFoundError";
    }
}

export class OutOfStockError extends Error {
    constructor(productId: number) {
        super(`Insufficient stock for product ${productId}`);
        this.name = "OutOfStockError";
    }
}

export class OrderNotFoundError extends Error {
    constructor(orderId: number) {
        super(`Order ${orderId} not found`);
        this.name = "OrderNotFoundError";
    }
}