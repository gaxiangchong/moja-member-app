import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ALL_ORDER_STATUSES,
  type OrderStatus,
} from '../../orders/order-status';

export class ClaimMemberDto {
  @IsUUID()
  customerId!: string;

  /** Shown in the member's notes, so a row in the database says where it came from. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;
}

export class SetOrderStatusDto {
  @IsIn(ALL_ORDER_STATUSES)
  status!: OrderStatus;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class InStoreReceiptDto {
  @IsString()
  @MaxLength(24)
  phoneE164!: string;

  /** Ringgit, as the POS reports it — 45.9 means RM45.90. */
  @IsNumber()
  @Min(0.01)
  @Max(100_000)
  amountRm!: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  receiptId?: string;
}

export class GiftVoucherDto {
  @IsUUID()
  customerId!: string;

  @IsUUID()
  campaignId!: string;
}

export class CreateGiftCodeDto {
  /** Sen, matching what redemption adds to the stored wallet. */
  @IsInt()
  @Min(100)
  @Max(1_000_000)
  amountSen!: number;
}
