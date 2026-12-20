import "reflect-metadata";
import { ArgumentMetadata, ValidationPipe } from "@nestjs/common";
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from "../../../common/validation-pipe.options";
import { UpdateClanDto } from "./update-clan.dto";

/**
 * 클랜 수정 입력의 HTML 제거.
 *
 * 만들 때(CreateClanDto)는 이름·설명에서 태그를 지우는데 수정할 때는 빠져 있어서,
 * 클랜장이 설명을 `</script><script>…` 로 바꾸면 그대로 저장됐다. 클랜 상세 페이지는
 * 이 값을 검색엔진용 `<script type="application/ld+json">` 안에 넣는다(2026-12 보안 점검).
 * 운영과 같은 전역 ValidationPipe 로 돌려 실제 요청과 같게 확인한다.
 */
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const meta: ArgumentMetadata = { type: "body", metatype: UpdateClanDto };

describe("UpdateClanDto — 이름·설명의 HTML 제거", () => {
  it("설명에 넣은 script 태그는 저장 전에 지워진다", async () => {
    const dto = await pipe.transform(
      { description: "모집중</script><script>alert(1)</script>" },
      meta,
    );
    expect(dto.description).toBe("모집중alert(1)");
  });

  it("이름에 넣은 태그도 지워진다", async () => {
    const dto = await pipe.transform({ name: "<b>스쿼드업</b>" }, meta);
    expect(dto.name).toBe("스쿼드업");
  });

  it("태그가 없는 보통 글은 그대로 둔다", async () => {
    const dto = await pipe.transform(
      { name: "스쿼드업 클랜", description: "매주 금요일 내전 > 같이 해요" },
      meta,
    );
    expect(dto.name).toBe("스쿼드업 클랜");
    expect(dto.description).toBe("매주 금요일 내전 > 같이 해요");
  });
});
